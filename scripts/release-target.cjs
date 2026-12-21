const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// Pin the complete, ordered destination tuple independently of the operator's environment.
const expected = 'dff7f07a17237f887d126bd2c933d62c949fb1606a14ad8fe9591b706f87e664';
function releaseTarget() {
  let target;
  try {
    target = JSON.parse(readFileSync(join(__dirname, '../release.targets.local.json'), 'utf8'));
  } catch {
    throw Error('Falta la configuración privada de destinos de publicación o es inválida.');
  }
  if (createHash('sha256').update(JSON.stringify(target)).digest('hex') !== expected)
    throw Error('El destino no coincide con el autorizado. Revise la configuración privada.');
  return target;
}

module.exports = releaseTarget;
if (require.main === module) {
  const { project, region, service, registry } = releaseTarget();
  process.stdout.write(JSON.stringify({ project, region, service, registry }));
}
