# Roteiro de conferência (050)

Cada linha é um caso pequeno, rodado sozinho, com a memória presa conferida antes e depois:

```bash
caffeinate -i -s npm run smoke -- <smoke> --headless --timeout 600 --query case=<caso>
```

| Smoke           | Caso        | O que confere                                                             | Critério       |
| --------------- | ----------- | ------------------------------------------------------------------------- | -------------- |
| `geometryGraph` | `grade`     | Campo em grade: regra com vizinhos e repetição contra a referência da CPU | fase A         |
| `terrain`       | `aneis`     | Malha em anéis: sem fresta em 600 quadros de voo; 10 cm sob a vista       | SC-001         |
| `terrain`       | `semente`   | Mesma semente: diferença zero, na origem e a 10⁶ m                        | SC-002         |
| `terrain`       | `colisao`   | Corpo em repouso a menos de 1 cm da superfície, em dez pontos             | SC-003         |
| `terrain`       | `raios`     | Sombra das montanhas e o terreno no reflexo                               | US1-5          |
| `terrain`       | `edicao`    | Valor editado: relevo novo sem quadro longo                               | FR-008         |
| `terrain`       | `rede`      | Todo rio só desce e termina em lago ou no mar; leito e margem marcados    | SC-004         |
| `ocean`         | `espectro`  | Altura significativa, período de pico, direção                            | SC-005         |
| `ocean`         | `dispersao` | Velocidade de fase em água funda e rasa                                   | SC-005         |
| `ocean`         | `repeticao` | Autocorrelação da superfície vista de 2 km                                | SC-006         |
| `ocean`         | `custo`     | Costa com terreno, mar e céu, sem contato                                 | SC-013, SC-015 |
| `shallowWater`  | `barragem`  | Rompimento de barragem sobre fundo molhado e seco                         | SC-007         |
| `shallowWater`  | `repouso`   | Lago sobre fundo irregular: sem corrente; massa conservada                | SC-007         |
| `shallowWater`  | `rio`       | Vazão igual em três seções; remanso e salto                               | SC-008         |
| `shallowWater`  | `costa`     | A onda que encurta, vira e quebra na praia                                | US3-4          |
| `waterCoupling` | `parado`    | Sem contato: zero partículas vivas                                        | SC-011         |
| `waterCoupling` | `pedra`     | Região ativa em até 2 quadros; ondas a 20 m com a velocidade certa        | SC-012         |
| `waterCoupling` | `massa`     | Ciclo completo: massa a menos de 0,5 %; degrau menor que 1 cm             | SC-010         |
| `waterCoupling` | `custo`     | Acréscimo da região ativa contra o tanque de hoje                         | SC-014         |
| `waterCoupling` | `queda`     | Cachoeira: partículas perto, nenhuma longe; vazão igual acima e abaixo    | US6            |
| `waterBodies`   | `empuxo`    | Fração submersa; velocidade da correnteza                                 | SC-009         |
| `waterBodies`   | `esteira`   | O corpo que se move levanta onda                                          | US7-4          |
| `waterBodies`   | `consulta`  | Altura, profundidade e velocidade num ponto                               | US7-5          |

Testes de unidade antes de registrar qualquer shader, estágio ou esquema:

```bash
npx vitest run
```

Regressões no fechamento (SC-017), uma por vez: `refraction`, `caustics`, `particles`, `particleEffects`,
`softSurface`, `parametricSurfaces`, `spatialQueries`, `meshCollider`, `rayScene`, `geometryGraph` (por caso),
`nodeGraphs`, `transforms`, `render`, `views`, `farOrigin`, `integration`, `globalIllumination`.

Cenas no aplicativo (`claflow-web`, porta 5184): `costa`, `lago-de-montanha`, `rio-e-cachoeira`, `objeto-na-agua`.
