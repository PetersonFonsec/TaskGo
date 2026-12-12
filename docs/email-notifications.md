# E-mails transacionais

Os e-mails da Proxi saem pelo [Resend](https://resend.com/docs/introduction), pela API HTTP. O canal é escolhido uma vez no `EmailModule` (`apps/backend/src/modules/notification/email.module.ts`) e todos os fluxos usam o mesmo `EmailTransport`.

## Configuração

| Variável | Obrigatória | Uso |
| --- | --- | --- |
| `RESEND_API_KEY` | Sim, segredo | Chave com permissão "Sending access" criada no painel do Resend (começa com `re_`). |
| `MAIL_FROM` | Sim | Remetente num domínio verificado no Resend, ex.: `Proxi <nao-responda@seu-dominio>`. |
| `MAIL_REPLY_TO` | Não | Endereço que recebe as respostas dos usuários. |
| `SMTP_URL` | Não | Alternativa para testes locais (Mailpit/MailHog). Só é usado sem `RESEND_API_KEY`. |
| `FRONTEND_URL` / `NOTIFICATION_FRONTEND_URL` | Para links | Origem pública do app usada nos botões dos e-mails. HTTPS em produção. |
| `PASSWORD_RESET_FRONTEND_URL` | Para recuperação | Destino do link de redefinição de senha. |

Ordem de escolha: Resend (`RESEND_API_KEY` + `MAIL_FROM`), depois SMTP (`SMTP_URL` + `MAIL_FROM`), depois apenas log. Sem provedor, a recuperação de senha responde 503 e os demais envios diretos usam log. As mensagens do outbox ficam pendentes até o limite de tentativas e depois exigem revisão.

Antes do primeiro envio real: verifique o domínio no Resend (registros SPF e DKIM no DNS) e use em `MAIL_FROM` um endereço desse domínio. Até lá, o Resend só aceita enviar para o e-mail da própria conta.

## Eventos cobertos

| Evento | Destinatário | Botão do e-mail |
| --- | --- | --- |
| Cadastro concluído (boas-vindas) | Novo usuário | Acessar a conta |
| Código de verificação de e-mail | Usuário | (código em destaque) |
| Recuperação de senha | Usuário | Criar nova senha (expira em 30 min) |
| Convite para o backoffice | Novo administrador | Ativar conta |
| Nova solicitação de serviço | Prestador | Aceitar ou recusar |
| Pedido aceito | Cliente | Pagar e garantir o horário |
| Pedido recusado ou cancelado pelo prestador | Cliente | Detalhes do pedido (avisa sobre estorno) |
| Pedido expirado (sem resposta ou sem pagamento) | Cliente e prestador | Buscar outro profissional / Meus pedidos |
| Pagamento confirmado: serviço agendado | Cliente | Acompanhar pedido |
| Pagamento confirmado: agendamento confirmado | Prestador | Ver o pedido |
| Prestador a caminho | Cliente | Acompanhar pedido |
| Serviço finalizado pelo prestador | Cliente | Confirmar conclusão |
| Cliente confirmou a conclusão | Prestador | Meus recebimentos |
| Cliente confirmou a conclusão (convite para avaliar) | Cliente | Avaliar |
| Nova avaliação recebida | Prestador | Ver o pedido |

Ainda não existem no produto, então não há e-mail: cancelamento pelo cliente e reagendamento (a rota de reagendamento está desativada).

## Formato e entrega

Cada e-mail é montado por `renderEmail` (`email-template.ts`) a partir de um conteúdo estruturado (saudação, parágrafos, botão, observação). O mesmo conteúdo gera a versão HTML, com o visual da marca e todo texto escapado, e a versão em texto puro. Os horários usam `America/Sao_Paulo`.

Os avisos críticos do pedido entram em `notification_outbox` na transação do pedido ou pagamento. A chave primária identifica evento, destinatário e canal. Uma nova tentativa mantém a mesma linha, a mesma mensagem e a mesma `Idempotency-Key` (o ID da linha). Um worker reserva a entrega e chama o provedor depois do commit. E-mail, push e in-app avançam separadamente. Autenticação, convites e demais envios diretos continuam fora do outbox, com até três tentativas HTTP por chamada ao Resend.

### Limites de entrega do outbox

O [Resend mantém chaves de idempotência por 24 horas](https://resend.com/docs/dashboard/emails/idempotency-keys). O worker registra a primeira reserva no PostgreSQL antes de qualquer requisição, inclusive se cair antes de salvar a resposta. O prazo para iniciar novas tentativas é de **23 horas** a partir dessa reserva, com uma hora de margem. Há no máximo 24 tentativas de envio, uma requisição por reserva, com timeout de dez segundos. A espera após a tentativa N é o menor valor entre uma hora e `5 × 2^N` segundos. Reservas interrompidas e indisponibilidade da configuração também consomem tentativas.

A [classificação de erros do Resend](https://resend.com/docs/api-reference/errors) orienta as ações abaixo.

| Resultado | Ação |
| --- | --- |
| HTTP 2xx com identificador do e-mail | Registrar aceite pelo provedor em `delivered_at`. A entrega na caixa do destinatário ainda pode falhar. |
| 429 ou 409 com `concurrent_idempotent_requests` | Tentar novamente dentro dos limites. |
| Timeout, rede, 408, 5xx ou sucesso sem identificador | Registrar a ambiguidade em `email_ambiguous_at` e repetir dentro dos limites. Pode ter ocorrido aceite. |
| Demais erros, inclusive credenciais inválidas, validação e 409 com corpo divergente | Suspender e encaminhar para revisão. |
| Prazo vencido, limite atingido, mudança de transporte ou linha antiga já tentada sem histórico do provedor | Encaminhar para revisão sem iniciar outro envio. |
| SMTP local sem confirmação, inclusive reserva perdida | Encaminhar para revisão. O SMTP genérico não garante deduplicação. |

O registro local evita duplicar a intenção. Sistemas externos podem aceitar o envio antes de perdermos a resposta. Não há garantia de entrega única. Mantenha o mesmo provedor, conta, remetente e configuração de resposta durante as tentativas. Uma troca de conta pode invalidar a proteção do provedor. Ao aplicar a migration, pare os workers antigos antes de iniciar a nova versão para que todos respeitem a suspensão de retries.

### Diagnóstico, revisão e retenção

Monitore a fila de revisão com acesso restrito, sem exportar o conteúdo das mensagens. A consulta abaixo omite o payload e os identificadores dos usuários.

```sql
SELECT email_transport, email_last_error, count(*), min(email_review_at)
FROM notification_outbox
WHERE channel = 'email' AND delivered_at IS NULL AND email_review_at IS NOT NULL
GROUP BY email_transport, email_last_error;
```

Use o ID da linha internamente para examinar `attempts`, `email_first_attempt_at`, `email_ambiguous_at` e `email_review_at`. O último erro guarda apenas uma classificação e códigos filtrados. O worker exclui as linhas em revisão de futuras reservas. Antes de qualquer reenvio, confira o histórico disponível no painel do provedor e registre a decisão operacional. Não limpe a chave nem reinicie o relógio para forçar uma nova tentativa. Se o aceite anterior for incerto ou o prazo tiver passado, um novo envio exige decisão humana explícita sobre o risco de duplicidade.

O outbox mantém os registros, inclusive os concluídos e os suspensos, sem expurgo automático. Apagar linhas permite recriar eventos já processados. O payload contém dados pessoais e deve permanecer sob os mesmos controles de acesso e retenção do banco. Ao definir uma rotina de expurgo, preserve as chaves enquanto o evento puder ser reproduzido e resolva as pendências antes de remover dados necessários à revisão.

## Testar localmente

Sem chave do Resend, rode um servidor de captura (ex.: Mailpit) e configure `SMTP_URL=smtp://localhost:1025`, um `MAIL_FROM` de teste e `FRONTEND_URL=http://localhost:4200`. Com uma chave de teste do Resend, envie para o e-mail da sua conta ou para os endereços de teste `delivered@resend.dev` e `bounced@resend.dev`. Os testes automatizados nunca enviam e-mail real.
