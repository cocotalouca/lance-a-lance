# Lance a Lance

Revisão de partidas do Chess.com, de graça, rodando inteira no navegador de quem usa.

Digite o usuário do Chess.com, escolha as partidas e o Stockfish 19 analisa tudo no
próprio computador da pessoa. Não há servidor, conta nem limite: o site é um
punhado de arquivos estáticos, pronto para o GitHub Pages.

> Projeto independente, sem vínculo com o Chess.com. As partidas vêm da
> [API pública](https://www.chess.com/news/view/published-data-api) dele.

## O que a revisão tem

| Recurso | Como funciona aqui |
|---|---|
| Segunda passada | Erros, imprecisões, capivaradas, brilhantes e lances únicos são reanalisados 4 níveis mais fundo antes do resultado final |
| Julgamento de cada lance | Brilhante, lance único, melhor, excelente, bom, livro, forçado, imprecisão, erro, chance perdida, capivarada, pela perda de chance de vitória (curva do Lichess) |
| Precisão por jogador | Fórmula publicada pelo Lichess (média ponderada pela volatilidade + média harmônica) |
| Rating na partida | Parte do rating de cada jogador e ajusta pela precisão, comparada com a precisão típica de cada faixa (medida em 11.675 lados de partidas públicas do Chess.com). Sem rating no PGN, usa só a precisão. Marcado como estimativa na tela |
| Linha do tempo | Gráfico de avaliação com as fases, selos nos lances notáveis e detalhes ao passar o mouse; gráfico do tempo gasto em cada lance |
| Nota por fase | Abertura, meio-jogo e final, pela precisão média em cada fase |
| Livro de aberturas | 3.865 posições do [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings) (domínio público), com o nome da abertura |
| Gráfico de avaliação | Clicável; erros marcados com pontos |
| Explicação do lance | Mate permitido ou perdido, material ganho ou perdido na linha do motor, sacrifício, lance único. Só fatos que o motor confirma |
| Melhor lance | Seta no tabuleiro e a linha inteira, clicável lance a lance |
| Motor ao vivo | 3 linhas do Stockfish na posição da tela, com liga/desliga |
| Explorar variações | Jogue no tabuleiro (clique ou arraste); o motor avalia cada lance |
| Tentar de novo | Nos erros, volta à posição e confere o lance que você tentar |
| Momentos-chave | Pula direto para os lances que decidiram a partida |
| PGN anotado | Copiar ou baixar, com símbolos (`$2`, `$4`…) e `[%eval]` |
| Várias partidas | Marque várias na lista e analise de uma vez; o resultado fica guardado no navegador |
| PGN colado | Qualquer partida, de qualquer lugar |
| Tela no formato do Chess.com | Resumo com treinador, gráfico e tabela; depois lance a lance com "Melhor", "Tentar de novo" e "Próximo" |
| Tabuleiro | Peças deslizam, selo do julgamento na casa, casas pintadas com a cor do julgamento, setas (em L para o cavalo), peças capturadas e vantagem material |
| Sons | Lance, captura, roque, xeque e fim de partida, sintetizados no navegador; dá para desligar |
| Escolha do motor | Stockfish 19 **lite** (1,8 MB, rápido) ou **completo** (rede NNUE grande, 95 MB, o mais forte), com profundidade de 12 a 24 |

## Como roda sem servidor

- **Partidas:** o navegador chama `api.chess.com/pub` direto (a API libera CORS).
- **Motores:** Stockfish 19 em WebAssembly, do
  [stockfish.js](https://github.com/nmrugg/stockfish.js), em dois sabores:

  | Motor | Download | Como analisa a partida | Velocidade (prof. 16, 8 núcleos) |
  |---|---|---|---|
  | Lite | 1,8 MB | até 6 motores single-threaded, cada um numa posição | ~4,5 posições/s |
  | Completo | 95 MB, uma vez | 2 motores com 3 threads cada (ou 2 single-threaded sem multithread) | ~1,5 posição/s |

  O completo usa ~150 MB de memória por motor; por isso os motores abrem um de
  cada vez e são no máximo dois (três de uma vez derrubavam a aba no Chrome).
- **Multithread no GitHub Pages:** threads em WebAssembly exigem
  `SharedArrayBuffer`, que exige os cabeçalhos COOP/COEP, que o GitHub Pages não
  deixa configurar. O `public/sw.js` (service worker) acrescenta esses cabeçalhos;
  na primeira visita a página recarrega uma vez para ficar sob ele. O mesmo
  service worker guarda o `.wasm` do motor no cache, então os 95 MB descem uma
  vez só. Sem service worker (navegadores antigos, modo privado de alguns), tudo
  continua funcionando em single-threaded.
- **Cache:** as avaliações ficam no `localStorage`. Reabrir uma partida é
  instantâneo, e mudar o critério de julgamento não exige reanalisar.

## Desenvolvimento

```bash
npm install      # instala e copia o motor para public/engine
npm run dev      # http://localhost:5173
npm run build    # gera dist/
```

O `npm install` copia os quatro motores (lite e completo, single e multithread)
para `public/engine/`, que fica fora do git: o workflow do Pages faz a mesma
cópia no build. O servidor local já manda os cabeçalhos de isolamento.

`npm run openings` regenera `src/openings.json` a partir de `data/openings/*.tsv`.

## Publicar no GitHub Pages

O workflow `.github/workflows/pages.yml` compila e publica a cada push na `main`.
No repositório, em **Settings → Pages**, escolha **Source: GitHub Actions**. Os
caminhos são relativos, então o site funciona em `usuario.github.io/qualquer-nome`.

## Organização da pasta

```
src/
  main.ts       rotas, tela inicial e lista de partidas
  chesscom.ts   API pública do Chess.com
  engine.ts     Stockfish em Web Workers: catálogo, pool de análise, motor ao vivo
  settings.ts   escolha de motor e profundidade
  analyzer.ts   fila de partidas, cache, resumo da partida
  analysis.ts   leitura do PGN, chance de vitória, julgamento, precisão
  report.ts     explicações, fases, nível estimado
  review.ts     tela de revisão
  board.ts      tabuleiro com peças animadas, clique e arrasto
  graph.ts      gráfico de avaliação
  icons.ts      selos dos julgamentos e ícones da interface (SVG próprios)
  sound.ts      sons dos lances (Web Audio)
  openings.ts   livro de aberturas
referencia/     clone do ChessIAnalyzer (app iOS), só para consulta; fora do git
```

## Licenças

- Código: GPL v3 ou posterior (o Stockfish é GPL v3, e o site o distribui).
- Peças: conjunto *cburnett*, de Colin M.L. Burnett (GPLv2+).
- Aberturas: lichess-org/chess-openings, domínio público (CC0).
