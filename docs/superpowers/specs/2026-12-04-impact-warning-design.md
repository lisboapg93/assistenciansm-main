# Aviso de impacto antes de salvar

**Intenção:** manter quem edita ciente de erros ou divergências futuras que a alteração vai causar. Nada é bloqueado: é só um aviso com Cancelar/Continuar.

**Abordagem escolhida (A):** o cliente calcula as consequências com funções puras em `src/lib/changeImpact.ts`. Lista vazia salva direto; com itens, abre `ImpactConfirmDialog`. Rejeitadas: aviso sempre (vira ruído) e cálculo no banco via RPC (custo e latência sem ganho, os dados já estão no cliente).

**Fluxos cobertos:**
- Editar membro (`getMemberEditImpacts`): nome exibido muda; sessões que deixam de resolver para o membro; perde opção de Mestre Assistente; sessões em que é Mestre Assistente ficam bloqueadas na próxima edição; tipos de sessão em que deixa de poder dirigir; deixa de poder explanar.
- Excluir membro (`getMemberDeletionImpacts`): sessões que citam o nome; sessões com ele como Mestre Assistente. A lista aparece dentro da confirmação de exclusão que já existia.
- Editar sessão (`getSessionEditImpacts`): consumo muda de mês/ano nos relatórios; tipo muda nas estatísticas; lote "Saldo AAAA-MM-DD - tipo" é renomeado.
- Saída/ajuste de lote (`getStockChangeImpacts`): lote zerado some do estoque e das fontes; ajuste altera o estoque total. A lista aparece na confirmação que já existia.

**Fora do escopo:** importação CSV (a pré-visualização já valida saldo linha a linha) e cadastro de nova sessão/membro (não altera dados existentes).

**Decisões do implementador:** sessões carregadas sob demanda (`useSessions` só com o diálogo aberto); enquanto carregam, salvar/excluir fica desabilitado; se a consulta falhar, o aviso usa só os dados de membros.
