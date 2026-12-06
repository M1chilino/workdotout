# WorkDotOut

PWA de dieta e treino para iPhone. HTML/CSS/JS puro, sem frameworks e sem build.
Funciona offline (IndexedDB + service worker) e sincroniza com o Supabase quando há rede.

## Arquivos

| Arquivo | Papel |
|---|---|
| `index.html`, `style.css` | Telas e tema escuro |
| `app.js` | Interface (Dieta, Treino, Config, login) |
| `storage.js` | **Todo** acesso a dados: IndexedDB, fila de sincronização, Supabase (REST) |
| `csv.js` | Leitura dos CSVs de dieta, treino e suplementos |
| `alimentos.json` | ~200 alimentos (por 100 g), base TACO complementada |
| `sw.js`, `manifest.json`, `icons/` | Instalação e modo offline |

## Rodar localmente

```bash
python3 -m http.server 8000
# abra http://localhost:8000
```

## Deploy no GitHub Pages

1. Crie um repositório e envie **só os arquivos do app**. O `.gitignore` já bloqueia `*.csv` e
   backups `*.json` pessoais. Confira com `git status` antes do commit.
   ```bash
   git init && git add . && git status   # nenhum .csv na lista
   git commit -m "WorkDotOut"
   git branch -M main
   git remote add origin https://github.com/<usuario>/workdotout.git
   git push -u origin main
   ```
2. No GitHub: **Settings → Pages → Source: Deploy from a branch → main / (root)**.
3. Em ~1 minuto o app estará em `https://<usuario>.github.io/workdotout/`.
4. No Supabase: **Authentication → URL Configuration**, adicione essa URL em *Site URL*/*Redirect URLs*.
5. No iPhone, abra a URL no Safari → Compartilhar → **Adicionar à Tela de Início**.

**A cada nova versão**, mude `CACHE = 'workdotout-vN'` em `sw.js`; sem isso, os aparelhos
continuam com os arquivos antigos.

## CSV

- Dieta: `refeicao,opcao,opcao_nome,alimento,quantidade_g,kcal,proteina_g,carbo_g,gordura_g,fibra_g`
  (`opcao` e `opcao_nome` são opcionais; sem elas, tudo é a opção 1). Refeições com mais de uma
  opção mostram botões na aba Dieta; a escolha do dia fica em `diet_option_choice` e só a opção
  escolhida entra no total do plano (sem escolha = opção 1).
- Treino: `dia,exercicio,series,repeticoes,descanso_s,observacao` (dia = A, B, C ou D)
- Suplementos: `suplemento,dose,horario,observacao` (`observacao` opcional; `horario` em HH:MM,
  aceita também `8h`, `8h30`). Aparecem no fim da aba Dieta com o check "tomei" do dia, não contam
  nas kcal. "Exportar lembretes (.ics)" gera um evento diário por suplemento com horário, com alarme
  na hora. Tabelas `supplements` e `supplement_log` (linha existe = tomado naquele dia).
- Separador `,` ou `;`; decimal com vírgula ou ponto. Cada importação substitui o plano; o histórico fica.

## Supabase

A URL e a chave **publicável** estão em `storage.js`. A chave publicável é feita para ficar no
navegador; os dados são protegidos pelo RLS (`user_id = auth.uid()`). Contas são criadas pelo
painel do Supabase (o app não tem cadastro).

- **Nome**: `profiles.display_name` da conta, lido a cada sincronização e guardado no aparelho.
- **Parceiro**: `rpc('get_partner_diet')` + `profiles` (o RLS só devolve o parceiro). Tela somente
  leitura (refeição, alimento e g). O último resultado fica no `localStorage`, fora do IndexedDB do
  plano, e é apagado ao sair da conta.
