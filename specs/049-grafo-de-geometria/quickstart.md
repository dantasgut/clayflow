# Quickstart: conferir a 049

Testes de unidade (cada nó contra a referência na CPU):

```sh
npx vitest run src/scene/graph src/elements/nodes
```

Casos do smoke `geometryGraph`, um por vez:

```sh
npm run smoke -- geometryGraph --headless --timeout 300 --query case=<caso>
```

| Caso        | História | O que confere                                                                    |
| ----------- | -------- | -------------------------------------------------------------------------------- |
| `atributo`  | US1      | A inclinação guardada e lida pelo material (SC-009)                              |
| `campo`     | US2      | O deslocamento com seleção por ruído, contra a referência (SC-001)               |
| `operacoes` | US4      | Primitivas, subdividir, juntar, apagar: contagens e valores (SC-001)             |
| `copias`    | US3      | Cem mil cópias de três peças: custo ≤ 1,1× o de entidades (SC-003)               |
| `milhao`    | US2      | Um milhão de pontos deslocados, com atributo e normais: ≤ 1/4 do quadro (SC-002) |
| `parado`    | US5      | O grafo parado custa o mesmo que a malha pronta (SC-004)                         |
| `edicao`    | US5      | Um valor editado aparece no quadro seguinte (SC-005)                             |
| `colisao`   | US5      | A bola pousa no chão do grafo (SC-006)                                           |
| `espelho`   | US5      | O chão do grafo no espelho (SC-007)                                              |
| `consulta`  | US6      | Pontos levados à superfície de outra malha; distâncias contra a referência       |
| `semente`   | US7      | Duas execuções iguais bit a bit; a 10⁶ m da origem (SC-008)                      |

Antes e depois de cada caso: `vm_stat | grep wired` e `ls -t /Library/Logs/DiagnosticReports | head -2`.
