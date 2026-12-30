# ASTRO — atestado independente de conclusão

**Estado atual: PARTIALLY_IMPLEMENTED / NOT_CONFIGURED.** A função de transição exige uma assinatura Ed25519 válida, mas a chave pública de produção e um serviço auditor separado ainda não estão configurados.

## Contrato criptográfico

A transição `VERIFICANDO -> CONCLUÍDA` exige:

- `ASTRO_AUDITOR_ID`: identificador esperado para o auditor independente.
- `ASTRO_AUDITOR_PUBLIC_KEY`: chave pública Ed25519 em PEM. Quebras de linha literais `\\n` também são aceitas.
- `verifiedBy`: deve corresponder exatamente ao identificador configurado.
- `verifiedAt`: timestamp ISO 8601 válido.
- `verificationResult`: resultado não vazio da revisão.
- `signature`: assinatura Ed25519 em Base64, produzida pela chave privada correspondente.

A função exportada `buildTaskVerificationPayload(task, verification)` define os bytes canônicos que o auditor deve assinar. O payload inclui versão do esquema, ID da tarefa, estado de destino, hash SHA-256 do objetivo/contexto/plano/ferramentas autorizadas/evidências, identidade, timestamp e resultado da revisão. Qualquer alteração nesses dados invalida a assinatura.

Depois da transição válida, o sistema grava o identificador, timestamp, hash das evidências e assinatura. O objeto e suas listas são congelados para impedir alterações posteriores.

## Separação de confiança

A chave privada deve permanecer exclusivamente no serviço/processo independente que revisa a tarefa. Ela não pode ser instalada no ASTRO executor, no APK, no repositório, em variáveis do serviço executor ou em logs. O backend ASTRO recebe somente a chave pública.

Uma string como `verifiedBy: "astro-auditor"` não é prova de identidade. Um auditor que compartilha o mesmo processo, credenciais ou autoridade do executor também não deve ser considerado independente.

## Configuração operacional

1. Gerar um par Ed25519 em ambiente seguro e isolado.
2. Manter a chave privada no cofre do serviço auditor, com acesso restrito.
3. Configurar no backend executor apenas `ASTRO_AUDITOR_ID` e `ASTRO_AUDITOR_PUBLIC_KEY`.
4. Fazer o auditor buscar a tarefa e revisar as evidências de forma independente.
5. O auditor assina o payload canônico e entrega o atestado ao backend.
6. Rotacionar a chave pública e a identidade de forma controlada, preservando a trilha dos atestados anteriores.

Não copie chaves privadas para GitHub, arquivos de configuração, APKs, prompts ou esta documentação.

## Limites atuais — não declarar como concluído

- `POST /api/astro/task` apenas registra tarefas recebidas; não inicia execução.
- O armazenamento de tarefas continua em memória.
- A rota pública de transição/recebimento do atestado ainda não foi implementada.
- Nenhum serviço auditor externo está conectado.
- As variáveis de produção ainda não foram configuradas ou verificadas.
- Os testes usam pares de chave efêmeros gerados em memória e não comprovam integração de produção.

Até a implementação do serviço auditor, transporte do atestado, persistência e validação ponta a ponta, a capacidade de auditoria deve permanecer `NOT_CONFIGURED` e nenhuma tarefa pode ser anunciada como concluída por revisão independente.
