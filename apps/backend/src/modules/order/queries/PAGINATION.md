# Paginação de pedidos

As rotas `GET /order`, `GET /order/client/:clientId` e
`GET /order/provider/:providerId` (também disponíveis sob `/orders`)
aceitam `page` e `limit` como parâmetros de query.

- `page`: inteiro entre 1 e 1.000.000; padrão 1.
- `limit`: inteiro entre 1 e 100; padrão 25.
- Valores inválidos retornam 400. A política também valida chamadas diretas aos handlers.
- A resposta continua sendo um array, sem envelope ou total de registros.
- A ordenação é `requestedAt DESC, id DESC`, com `skip = (page - 1) * limit`.
- O filtro da conta é aplicado antes da paginação. As rotas com ID de conta exigem
  correspondência com a identidade autenticada.

As telas de início do cliente, início do prestador e histórico pedem páginas de
25 registros e oferecem navegação anterior/próxima. Os filtros e agrupamentos
dessas telas se aplicam à página carregada. Uma página completa permite tentar
a próxima; quando a quantidade total é múltipla de 25, essa tentativa pode retornar
uma página vazia, com retorno à anterior disponível.

O desempate por ID impede duplicações entre páginas com dados estáveis.
Paginação por offset não oferece snapshot: novas inserções ou remoções entre
requisições podem deslocar registros. Não há busca automática de todo o histórico.

Os testes de banco em `order-pagination.integration.spec.ts` usam
`ORDER_TEST_DATABASE_URL` e exigem PostgreSQL local descartável na porta 55432,
com o banco `taskgo_test` ou `taskgo_abacatepay_verify`. O CI usa `proxi_verify`
na porta 5432. Sem essa variável, a suíte é ignorada localmente e falha no GitHub Actions.
