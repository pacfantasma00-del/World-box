import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import {
  addTaskEvidence,
  buildTaskVerificationPayload,
  createReceivedTask,
  transitionTask,
  type TaskVerification,
} from './task';

function prepareTask() {
  const task = createReceivedTask({ goal: 'Auditar repositório', context: 'CI', riskLevel: 'LOW' });
  transitionTask(task, 'ANALISANDO');
  transitionTask(task, 'PLANEJADA');
  transitionTask(task, 'VALIDANDO');
  transitionTask(task, 'EXECUTANDO');
  transitionTask(task, 'VERIFICANDO');
  addTaskEvidence(task, 'Teste automatizado executado com saída 0.');
  return task;
}

function withAuditorEnvironment<T>(publicKey: string, run: () => T): T {
  const oldId = process.env.ASTRO_AUDITOR_ID;
  const oldKey = process.env.ASTRO_AUDITOR_PUBLIC_KEY;
  process.env.ASTRO_AUDITOR_ID = 'auditor-ci';
  process.env.ASTRO_AUDITOR_PUBLIC_KEY = publicKey;
  try {
    return run();
  } finally {
    if (oldId === undefined) delete process.env.ASTRO_AUDITOR_ID;
    else process.env.ASTRO_AUDITOR_ID = oldId;
    if (oldKey === undefined) delete process.env.ASTRO_AUDITOR_PUBLIC_KEY;
    else process.env.ASTRO_AUDITOR_PUBLIC_KEY = oldKey;
  }
}

function signedAttestation(
  task: ReturnType<typeof prepareTask>,
  privateKey: KeyObject,
  overrides: Partial<Omit<TaskVerification, 'signature'>> = {},
): TaskVerification {
  const unsigned = {
    verifiedBy: 'auditor-ci',
    verifiedAt: new Date().toISOString(),
    verificationResult: 'Evidências conferidas; critérios satisfeitos.',
    ...overrides,
  };
  const signature = sign(
    null,
    Buffer.from(buildTaskVerificationPayload(task, unsigned), 'utf8'),
    privateKey,
  ).toString('base64');
  return { ...unsigned, signature };
}

test('nova tarefa permanece recebida e sem evidência fabricada', () => {
  const task = createReceivedTask({ goal: 'Auditar repositório', context: '', riskLevel: 'LOW' });
  assert.equal(task.status, 'RECEBIDA');
  assert.equal(task.attempts, 0);
  assert.deepEqual(task.evidence, []);
  assert.equal(task.completedAt, undefined);
});

test('não permite marcar tarefa recebida como concluída', () => {
  const task = createReceivedTask({ goal: 'Teste', context: '', riskLevel: 'LOW' });
  assert.throws(() => transitionTask(task, 'CONCLUÍDA'), /Transição inválida/);
});

test('conclusão fica bloqueada sem identidade e chave pública do auditor', () => {
  const task = prepareTask();
  const oldId = process.env.ASTRO_AUDITOR_ID;
  const oldKey = process.env.ASTRO_AUDITOR_PUBLIC_KEY;
  delete process.env.ASTRO_AUDITOR_ID;
  delete process.env.ASTRO_AUDITOR_PUBLIC_KEY;
  try {
    assert.throws(
      () => transitionTask(task, 'CONCLUÍDA', {
        verifiedBy: 'astro-auditor',
        verifiedAt: new Date().toISOString(),
        verificationResult: 'Aprovado',
        signature: 'A'.repeat(88),
      }),
      /ASTRO_AUDITOR_ID e ASTRO_AUDITOR_PUBLIC_KEY/,
    );
    assert.equal(task.status, 'VERIFICANDO');
    assert.equal(task.completedAt, undefined);
  } finally {
    if (oldId === undefined) delete process.env.ASTRO_AUDITOR_ID;
    else process.env.ASTRO_AUDITOR_ID = oldId;
    if (oldKey === undefined) delete process.env.ASTRO_AUDITOR_PUBLIC_KEY;
    else process.env.ASTRO_AUDITOR_PUBLIC_KEY = oldKey;
  }
});

test('conclusão exige assinatura Ed25519 independente vinculada às evidências', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const task = prepareTask();

  withAuditorEnvironment(publicPem, () => {
    const attestation = signedAttestation(task, privateKey);
    transitionTask(task, 'CONCLUÍDA', attestation);
    assert.equal(task.status, 'CONCLUÍDA');
    assert.equal(task.verifiedBy, 'auditor-ci');
    assert.equal(task.verificationSignature, attestation.signature);
    assert.match(task.verificationEvidenceSha256 ?? '', /^[a-f0-9]{64}$/);
    assert.ok(task.verifiedAt);
    assert.ok(task.completedAt);
    assert.throws(
      () => addTaskEvidence(task, 'Nova evidência após conclusão.'),
      /não pode ser alterada/,
    );
    assert.throws(() => task.evidence.push('Mutação direta após atestado.'), TypeError);
    assert.throws(() => { task.goal = 'Objetivo adulterado'; }, TypeError);
  });
});

test('rejeita atestado adulterado após assinatura', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const task = prepareTask();

  withAuditorEnvironment(publicPem, () => {
    const attestation = signedAttestation(task, privateKey);
    assert.throws(
      () => transitionTask(task, 'CONCLUÍDA', {
        ...attestation,
        verificationResult: 'Resultado substituído depois da assinatura.',
      }),
      /assinatura não confere/,
    );
    assert.equal(task.status, 'VERIFICANDO');
  });
});

test('rejeita assinatura apresentada por identidade diferente da configurada', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const task = prepareTask();

  withAuditorEnvironment(publicPem, () => {
    const attestation = signedAttestation(task, privateKey, { verifiedBy: 'outro-auditor' });
    assert.throws(
      () => transitionTask(task, 'CONCLUÍDA', attestation),
      /não corresponde a ASTRO_AUDITOR_ID/,
    );
  });
});
