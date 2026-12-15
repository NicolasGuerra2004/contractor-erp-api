import { MigrationInterface, QueryRunner } from "typeorm";

export class AddUserSessionVersion1797304599986 implements MigrationInterface {
    name = 'AddUserSessionVersion1797304599986'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" ADD "session_version" integer NOT NULL DEFAULT '0'`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "session_version"`);
    }

}
