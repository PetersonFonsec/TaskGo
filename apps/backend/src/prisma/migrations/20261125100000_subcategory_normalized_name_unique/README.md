# Unicidade dos nomes de subcategorias

O índice garante unicidade por categoria e `lower(btrim(name))`, inclusive para gravações concorrentes, seeds e importações. Maiúsculas/minúsculas e espaços ASCII externos são equivalentes; acentos e espaços internos permanecem significativos. O Prisma não representa índices de expressão no schema; a migration é a fonte de verdade.

A migration não apaga nem renomeia registros existentes. Se houver duplicatas, aborta antes de criar o índice. Faça o saneamento explicitamente após revisar o catálogo:

```sql
SELECT "categoryId", lower(btrim(name)) AS normalized_name,
       array_agg(id ORDER BY id) AS ids, array_agg(name ORDER BY id) AS names
FROM subcategories
GROUP BY "categoryId", lower(btrim(name))
HAVING count(*) > 1;
```

Para cada grupo, escolha com o responsável do catálogo se os itens representam o mesmo serviço ou serviços diferentes. Para itens diferentes, renomeie explicitamente para nomes distintos. Para itens equivalentes, confirme referências e exporte os registros antes de remover a duplicata escolhida. Apenas desativar não resolve: o contrato impede nomes duplicados também entre inativos. Não faça exclusão automática por menor/maior ID.

Após saneamento e revisão, confirme que a consulta retorna zero linhas. Se o Prisma tiver registrado a tentativa como falha, use `prisma migrate resolve --rolled-back 20261125100000_subcategory_normalized_name_unique` no ambiente correto antes de executar novamente o deploy de migrations. Não rode reset em produção.

O lock impede novas escritas entre a verificação e a criação do índice; agende a migration conforme o tamanho e tráfego da tabela.
