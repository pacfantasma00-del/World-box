import { createHash, createPublicKey, randomUUID, verify as verifySignature, type KeyObject } from 'node:crypto';
import type { AstroTask } from './matrix';

type NewTaskInput = {
  goal: string;
  context: string;
  riskLevel: AstroTask['riskLevel'];
};

export type TaskVerification = {
  verifiedBy: string;
  verifiedAt: string;
  verificationResult: string;
  signature: string;
};

type UnsignedTaskVerification = Pick<TaskVerification, 'verifiedBy' | 'verifiedAt' | 'verificationResult'>;

const allowedTransitions: Record<AstroTask['status'], AstroTask['status'][]> = {
  RECEBIDA: ['ANALISANDO'],
  ANALISANDO: ['PLANEJADA', 'FALHOU'],
  PLANEJADA: ['VALIDANDO', 'FALHOU'],
  VALIDANDO: ['EXECUTANDO', 'FALHOU'],
  EXECUTANDO: ['VERIFICANDO', 'FALHOU'],
  VERIFICANDO: ['CONCLUÍDA', 'FALHOU'],
  CONCLUÍDA: [],
  FALHOU: [],
};

function evidenceDigest(task: AstroTask): string {
  const reviewedState = {
    id: task.id,
    goal: task.goal,
    context: task.context,
    prerequisites: task.prerequisites,
    plan: task.plan,
    authorizedTools: task.authorizedTools,
    riskLevel: task.riskLevel,
    evidence: task.evidence,
  };
  return createHash('sha256').update(JSON.stringify(reviewedState), 'utf8').digest('hex');
}

/**
 * Canonical bytes signed by a separately controlled Ed25519 auditor.
 * The payload binds the attestation to this task and its exact evidence.
 */
export function buildTaskVerificationPayload(
  task: AstroTask,
  verification: UnsignedTaskVerification,
): string {
  return JSON.stringify({
    schema: 'astro-task-verification/v1',
    taskId: task.id,
    targetStatus: 'CONCLUÍDA',
    evidenceSha256: evidenceDigest(task),
    verifiedBy: verification.verifiedBy.trim(),
    verifiedAt: verification.verifiedAt,
    verificationResult: verification.verificationResult.trim().slice(0, 2000),
  });
}

function verifyIndependentAttestation(
  task: AstroTask,
  verification: TaskVerification | undefined,
): { verifiedAt: number; evidenceSha256: string; verificationResult: string; signature: string; verifiedBy: string } {
  if (!verification) {
    throw new Error('Conclusão exige atestado assinado por auditor independente.');
  }

  const expectedAuditor = process.env.ASTRO_AUDITOR_ID?.trim();
  const publicKeyPem = process.env.ASTRO_AUDITOR_PUBLIC_KEY?.replace(/\\n/g, '\n').trim();
  if (!expectedAuditor || !publicKeyPem) {
    throw new Error('Auditor independente não configurado: ASTRO_AUDITOR_ID e ASTRO_AUDITOR_PUBLIC_KEY são obrigatórios.');
  }

  const verifiedBy = verification.verifiedBy.trim();
  if (!verifiedBy || verifiedBy !== expectedAuditor) {
    throw new Error('Identidade do auditor não corresponde a ASTRO_AUDITOR_ID.');
  }

  const verifiedAt = Date.parse(verification.verifiedAt);
  if (!Number.isFinite(verifiedAt) || verifiedAt > Date.now() + 5 * 60 * 1000) {
    throw new Error('Timestamp do atestado inválido ou no futuro.');
  }

  const verificationResult = verification.verificationResult.trim().slice(0, 2000);
  if (!verificationResult) {
    throw new Error('Resultado da verificação é obrigatório.');
  }

  const signature = verification.signature.trim();
  const signatureBytes = Buffer.from(signature, 'base64');
  if (
    signatureBytes.length !== 64 ||
    signatureBytes.toString('base64').replace(/=+$/, '') !== signature.replace(/=+$/, '')
  ) {
    throw new Error('Assinatura Ed25519 inválida.');
  }

  let publicKey: KeyObject;
  try {
    publicKey = createPublicKey(publicKeyPem);
  } catch {
    throw new Error('ASTRO_AUDITOR_PUBLIC_KEY não contém uma chave pública PEM válida.');
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('ASTRO_AUDITOR_PUBLIC_KEY deve usar Ed25519.');
  }

  const payload = buildTaskVerificationPayload(task, {
    verifiedBy,
    verifiedAt: verification.verifiedAt,
    verificationResult,
  });
  let valid = false;
  try {
    valid = verifySignature(null, Buffer.from(payload, 'utf8'), publicKey, signatureBytes);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new Error('Atestado rejeitado: assinatura não confere com a tarefa e suas evidências.');
  }

  return {
    verifiedAt,
    evidenceSha256: evidenceDigest(task),
    verificationResult,
    signature,
    verifiedBy,
  };
}

export function createReceivedTask(input: NewTaskInput): AstroTask {
  const now = Date.now();
  return {
    id: `task_${randomUUID()}`,
    goal: input.goal,
    context: input.context,
    prerequisites: [],
    plan: [],
    authorizedTools: [],
    riskLevel: input.riskLevel,
    status: 'RECEBIDA',
    attempts: 0,
    evidence: [],
    verificationResult: 'PENDENTE: nenhuma execução ou verificação realizada.',
    nextAction: 'Classificar risco e elaborar plano.',
    createdAt: now,
  };
}

export function addTaskEvidence(task: AstroTask, evidence: string): void {
  if (task.status === 'CONCLUÍDA') {
    throw new Error('Evidência não pode ser alterada após a conclusão atestada.');
  }
  const value = evidence.trim();
  if (!value) throw new Error('Evidência vazia não é permitida.');
  task.evidence.push(value.slice(0, 2000));
}

export function transitionTask(
  task: AstroTask,
  nextStatus: AstroTask['status'],
  verification?: TaskVerification,
): AstroTask {
  if (!allowedTransitions[task.status].includes(nextStatus)) {
    throw new Error(`Transição inválida: ${task.status} -> ${nextStatus}`);
  }

  if (nextStatus === 'CONCLUÍDA') {
    if (task.status !== 'VERIFICANDO' || task.evidence.length === 0) {
      throw new Error('Conclusão exige estado VERIFICANDO e evidência.');
    }
    const attestation = verifyIndependentAttestation(task, verification);
    task.verifiedBy = attestation.verifiedBy;
    task.verifiedAt = attestation.verifiedAt;
    task.verificationResult = attestation.verificationResult;
    task.verificationEvidenceSha256 = attestation.evidenceSha256;
    task.verificationSignature = attestation.signature;
    task.completedAt = Date.now();
  }

  if (nextStatus === 'EXECUTANDO') task.attempts += 1;
  task.status = nextStatus;
  if (nextStatus === 'CONCLUÍDA') {
    Object.freeze(task.prerequisites);
    Object.freeze(task.plan);
    Object.freeze(task.authorizedTools);
    Object.freeze(task.evidence);
    Object.freeze(task);
  }
  return task;
}
