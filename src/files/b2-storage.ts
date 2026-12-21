import { localOnly } from '../config/environment-guard';
import {
  GetBucketAclCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import {
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Readable } from 'node:stream';
import {
  DocumentStorage,
  LocalDocumentStorage,
  StoredFile,
} from './document-storage';
import { FileFolder } from './enums/file-folder.enum';

export class B2DocumentStorage
  extends DocumentStorage
  implements OnModuleInit, OnModuleDestroy
{
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
  ) {
    super();
  }

  async onModuleInit() {
    // B2 objects inherit the bucket's visibility. Never start against a public bucket.
    const { Owner, Grants } = await this.client
      .send(new GetBucketAclCommand({ Bucket: this.bucket }))
      .catch(() => {
        throw new Error('Unable to verify B2 bucket privacy');
      });
    if (
      !Owner?.ID ||
      !Grants?.length ||
      !Grants.every(
        (grant) =>
          grant.Grantee?.ID === Owner.ID && grant.Permission === 'FULL_CONTROL',
      )
    ) {
      throw new Error('B2 bucket must be private');
    }
  }

  onModuleDestroy() {
    this.client.destroy();
  }

  // Keep unlinked objects, including uploads that lose a concurrent version check.
  // Neither the API nor the inventory requires permission to delete B2 objects.
  async put(folder: FileFolder, name: string, bytes: Buffer, mime: string) {
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: `${folder}/${name}`,
          Body: bytes,
          ContentLength: bytes.length,
          ContentType: mime,
        }),
      );
    } catch {
      throw new ServiceUnavailableException('Document storage unavailable');
    }
  }

  async hasFile(folder: FileFolder, name: string) {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: folder + '/' + name,
        }),
        { abortSignal: AbortSignal.timeout(4000) },
      );
      return (result.ContentLength ?? 0) > 0;
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 404
      )
        return false;
      throw new ServiceUnavailableException('Document storage unavailable');
    }
  }

  async open(folder: FileFolder, name: string) {
    try {
      const { Body } = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: `${folder}/${name}`,
        }),
      );
      if (Body instanceof Readable) return Body;
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 404
      )
        throw new NotFoundException('File not found');
    }
    throw new ServiceUnavailableException('Document storage unavailable');
  }

  // Read-only archive adapter. Surfaces historical versions and tombstones.
  async *versions(folder: FileFolder) {
    const prefix = folder + '/';
    let key: string | undefined;
    let version: string | undefined;
    const visited = new Set<string>();
    do {
      const page = await this.client.send(
        new ListObjectVersionsCommand({
          Bucket: this.bucket,
          Prefix: prefix,
          KeyMarker: key,
          VersionIdMarker: version,
        }),
      );
      for (const { item, removed } of [
        ...(page.Versions ?? []).map((item) => ({ item, removed: false })),
        ...(page.DeleteMarkers ?? []).map((item) => ({ item, removed: true })),
      ]) {
        if (
          !item.Key?.startsWith(prefix) ||
          !item.LastModified ||
          !item.VersionId ||
          item.IsLatest === undefined
        )
          throw new Error('Incomplete version inventory');
        if (!removed && (!('Size' in item) || item.Size == null))
          throw new Error('Missing version size');
        yield {
          key: item.Key,
          version: item.VersionId,
          latest: item.IsLatest,
          modified: item.LastModified.toISOString(),
          removed,
          size: 'Size' in item ? item.Size : 0,
          etag: 'ETag' in item ? item.ETag : undefined,
        };
      }
      if (!page.IsTruncated) return;
      key = page.NextKeyMarker;
      version = page.NextVersionIdMarker;
      const cursor = JSON.stringify([key, version]);
      if (!key || visited.has(cursor))
        throw new Error('Incomplete version pagination');
      visited.add(cursor);
    } while (true);
  }

  async readVersion(key: string, version: string | null, etag?: string) {
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        VersionId: version ?? undefined,
        IfMatch: etag,
      }),
    );
    if (!(result.Body instanceof Readable))
      throw new Error('Missing object body');
    if (
      (version && result.VersionId && version !== result.VersionId) ||
      (etag && result.ETag && result.ETag !== etag)
    ) {
      result.Body.destroy();
      throw new Error('Document changed during backup');
    }
    return result.Body;
  }

  async *list(folder: FileFolder): AsyncGenerator<StoredFile> {
    const prefix = folder + '/';
    let token: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: token,
        }),
      );
      for (const { Key, Size, LastModified, ETag } of page.Contents ?? []) {
        if (!Key?.startsWith(prefix)) continue;
        const name = Key.slice(prefix.length);
        if (!name || name.includes('/')) continue;
        if (LastModified == null || Size == null)
          throw new Error('Incomplete B2 metadata');
        yield { name, size: Size, mtime: LastModified, etag: ETag };
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
      if (page.IsTruncated && (!token || seen.has(token)))
        throw new Error('Incomplete B2 inventory');
      if (token) seen.add(token);
    } while (token);
  }
}

export function createDocumentStorage(env: NodeJS.ProcessEnv = process.env) {
  if (localOnly(env) || env.NODE_ENV !== 'production')
    return new LocalDocumentStorage();
  const {
    B2_BUCKET: bucket,
    B2_REGION: region,
    B2_ENDPOINT: endpoint,
    B2_KEY_ID: accessKeyId,
    B2_APPLICATION_KEY: secretAccessKey,
  } = env;
  if (
    !bucket ||
    !region ||
    !/^[a-z0-9-]+$/.test(region) ||
    endpoint?.replace(/\/$/, '') !== `https://s3.${region}.backblazeb2.com` ||
    !accessKeyId ||
    !secretAccessKey
  ) {
    throw new Error('Missing or inconsistent B2 settings');
  }
  const client = new S3Client({
    endpoint,
    region,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 5000, requestTimeout: 30000 },
  });
  return new B2DocumentStorage(client, bucket);
}
