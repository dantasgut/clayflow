# Modelo de dados: terreno procedural e águas em grande escala (050)

Os nomes são os da API de autoria; os layouts são do motor.

## No Grafo de Geometria (P1)

| Entidade         | O que é                                                                                                   | Regras                                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Campo em grade   | Tipo de conjunto: grade W × H com tamanho de célula e origem no mundo (bloco + local), valores por célula | Os valores são atributos com nome (o layout da 049, domínio "célula"); W, H ≤ o limite do adaptador      |
| Regra de célula  | Grafo de ponto avaliado por célula; lê a célula e as vizinhas por deslocamento inteiro                    | Fora da grade: o valor da borda (ou o declarado); a escrita vai para outro buffer (nunca lê o que grava) |
| Repetição        | Trecho do grafo executado N vezes, ou até um contador de mudanças zerar, com teto                         | O teto é obrigatório; o contador é lido na GPU (despacho indireto), sem leitura de volta                 |
| Saída em páginas | O campo gravado nas páginas de um Resource de destino                                                     | Anuncia a produção (`produced`) como as outras saídas do grafo                                           |

## Relevo

| Entidade          | Campos                                                                                                                               | Regras                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `Terrain`         | grafo do relevo, semente, extensão (m), resolução de perto (m), nível do mar (m), chuva (mm/ano), nascentes                          | Um por domínio; a edição refaz em segundo plano, o anterior vale até o novo ficar pronto                             |
| Páginas do relevo | por célula: altura (m), sedimento (m), umidade, marca (seco, margem, leito), receptor do escoamento, vazão (m³/s), nível da água (m) | Nível grosso: o domínio inteiro; níveis finos: anéis por vista, determinísticos pela posição no mundo                |
| Malha em anéis    | N níveis de n² vértices em volta de uma vista, contagem fixa                                                                         | Vértices presos à grade do nível; na faixa de transição o vértice ímpar desliza para o par; uma por vista que a pede |

Estados do `Terrain`: `pendente` → `gerando` (nível grosso, depois os anéis) → `pronto`; `editado` → `gerando` com o
anterior valendo → `pronto`.

## Rede de água

| Entidade       | Campos                                                                                   | Regras                                                                |
| -------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `WaterNetwork` | derivada do `Terrain`: por célula do nível grosso, receptor, vazão, bacia, nível do lago | Todo caminho desce até o mar ou até um lago; recalculada com o relevo |
| Trecho de rio  | células com vazão acima do limiar; largura e profundidade pela vazão e pela declividade  | Raso ou profundo pela razão profundidade/largura                      |
| Lago           | bacia fechada, nível de transbordo, célula de saída                                      | A saída alimenta o rio abaixo                                         |
| Queda          | trecho em que o leito cai mais que o limiar por célula                                   | Vazão igual acima e abaixo                                            |

## Águas

| Entidade        | Campos                                                                                                           | Regras                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `Ocean`         | vento (m/s, direção), pista (m), profundidade ao largo (m), nível (m), swell, material                           | Função do tempo e dos parâmetros; sem estado entre quadros                                                  |
| Cascata         | lado da pista (m), faixa de número de onda, deslocamento, derivadas, Jacobiano (256²)                            | Faixas disjuntas entre cascatas                                                                             |
| `Lake`          | nível (m) ou a bacia da rede; vento; material                                                                    | Posto à mão ou derivado                                                                                     |
| `River`         | caminho e vazão (m³/s), ou o trecho da rede; material                                                            | Caminho que sobe é recusado com aviso                                                                       |
| `ShallowWater`  | por nível de grade em volta da vista: profundidade h (m), fluxos nas faces (m²/s), leito (das páginas do relevo) | Estado pelo canal temporal; h ≥ 0; iniciado e alimentado pela solução estacionária e pelo espectro na borda |
| `WaterFoam`     | cobertura por célula (0 a 1)                                                                                     | Cresce na quebra e com as partículas que voltam; decai no tempo                                             |
| `WaterCoupling` | orçamento de partículas, raio de acionamento em volta da vista, faixa de mistura, tempo de calma                 | Massa conservada; pedidos além do orçamento: os mais próximos das vistas, evento para os demais             |
| `WaterQuery`    | ponto → altura da água (m), profundidade (m), velocidade (m/s)                                                   | Par de pools consulta/resposta, como `RayQuery`                                                             |

## Eventos

| Evento              | Quando                                                                        |
| ------------------- | ----------------------------------------------------------------------------- |
| `terrainReady`      | O relevo (ou a edição dele) ficou pronto                                      |
| `waterNetworkReady` | A rede de água foi derivada                                                   |
| `waterRegionDenied` | Um pedido de região de partículas ficou sem orçamento                         |
| `waterPathRejected` | Um rio posto à mão sobe                                                       |
| `waterUnavailable`  | Água ampla sem estrutura de raios na cena (sem reflexo nem refração traçados) |

## Conservação (o que os testes conferem)

- Águas rasas: Σ h·A constante a menos de fontes e sumidouros declarados.
- Rio: vazão igual entre seções sem afluente.
- Troca: massa das partículas vivas + Σ h·A·ρ constante num ciclo.
- Queda: vazão que sai do leito de cima = vazão que entra embaixo.
