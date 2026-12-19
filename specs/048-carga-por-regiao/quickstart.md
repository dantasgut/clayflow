# Quickstart: conferir a 048

Cada passo é um caso pequeno do smoke `regions`, rodado sozinho:

```sh
npm run smoke -- regions --headless --timeout 300 --query case=<caso>
```

| Caso        | História | O que confere                                                                                                      |
| ----------- | -------- | ------------------------------------------------------------------------------------------------------------------ |
| `manual`    | US1      | 100 regiões declaradas, 4 carregadas: memória e quadro iguais aos da cena só com as 4 (SC-006)                     |
| `ciclo`     | US1      | Carregar e descarregar 100 vezes: a memória contada volta ao começo                                                |
| `percurso`  | US2      | 20 km a 300 km/h em regiões sintéticas: quadro mais longo ≤ 2× o mediano, p99 ≤ 1,25× (SC-001, SC-002)             |
| `fronteira` | US2      | Ida e volta na fronteira: nenhuma carga nem descarga repetida                                                      |
| `niveis`    | US3      | Mil corpos numa região só desenhada: ≤ 2 % no tempo de simulação; a troca vale no quadro seguinte (SC-003, SC-009) |
| `borda`     | US3      | Um corpo que cruza para uma região só desenhada congela sem atravessar o chão                                      |
| `detalhe`   | US4      | Dez mil cópias: desenho ≤ 1/3 do de detalhe máximo; imagem a < 1 % (SC-007)                                        |
| `troca`     | US4      | Aproximação: nenhuma troca muda mais que 2 % dos pixels da peça (SC-008)                                           |
| `teto`      | US5      | Vaivém num mundo maior que o teto: a conta nunca passa do teto; volta ao começo (SC-005, reduzido)                 |
| `semente`   | US6      | Duas cargas da mesma região por regra: conteúdo igual bit a bit (SC-011)                                           |
| `parado`    | todas    | Vistas paradas: quadro igual ao da cena sem regiões (SC-010)                                                       |

Antes e depois de cada caso: `vm_stat | grep wired` e `ls -t /Library/Logs/DiagnosticReports | head -2`.

Testes de unidade: `npx vitest run src/scene/systems src/elements/regions src/elements/geometry`.
