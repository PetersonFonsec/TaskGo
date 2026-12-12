# Recuperação de push no outbox

O worker mantém um único lease por evento, destinatário e canal. Na primeira tentativa, registra em `notification_outbox.push_pending_devices` uma lista de hashes SHA-256 dos pares de ID do dispositivo e família de sessão. O outbox não precisa guardar os tokens do FCM. A coluna nula em registros antigos indica que a lista ainda não foi capturada. A primeira tentativa após a migração não consegue reconstruir confirmações anteriores.

Cada tentativa consulta novamente os dispositivos com sessões ativas do usuário e envia somente à interseção com a lista pendente. Um aparelho associado a outra sessão não herda a entrega. A checagem não cancela requisições já em trânsito quando ocorre um logout.

O FCM informa ao adaptador o resultado de cada chamada. O contrato de `PushTransport` considera aceitos os tokens fora das listas de falhas e inválidos. Após o retorno do lote, o worker grava apenas as falhas transitórias e remove os registros inválidos ainda vinculados ao mesmo usuário e sessão, numa transação condicionada ao lease. Uma exceção sem resultados mantém a lista anterior. A lista vazia permite concluir o job sem reenviar após reinício, mesmo se a confirmação final do job falhar.

O `eventId` é estável para permitir correlação. Uma resposta perdida, um processo interrompido antes da gravação do lote ou a perda do lease durante o envio podem gerar nova tentativa de uma mensagem já aceita. A aceitação pelo FCM não comprova exibição no aparelho e não garante entrega única.
