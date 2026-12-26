---
sidebar_position: 26
title: Terreno e águas
---

# Terreno e águas — o relevo, a rede de água, o mar, os rios e os corpos na água (spec 050)

O autor declara o relevo por camadas de ruído (ou por uma regra própria), a chuva, o nível do mar e o vento. O motor
calcula na GPU o relevo em detalhe em volta da câmera, por onde a água escoa e onde ela fica, os vales que ela escava, as
ondas do mar, a água rasa que corre e os corpos que boiam nela. Nada disto pede código de sombreamento.

| Peça | O que é | Como se usa |
|---|---|---|
| `terrain(opções)` | O relevo: malha em anéis em volta da vista (células de 10 cm sob ela, até 16 km), colisor, sombra e raios | `terrain({ seed: 7 }).add(new StandardMaterial()).add(terrainMaterial()).add(new Transform())` |
| `waterNetwork(relevo, opções)` | A rede de água do relevo num domínio fixo: lagos, rios, o relevo escavado | `waterNetwork(terrainRelief(o), { rain: 1.5 })`, e `terrain({ ...o, water: rede })` |
| `freshWaters(rede)` | A superfície dos rios e dos lagos da rede | `freshWaters(rede).add(new StandardMaterial()).add(freshWater()).add(new Transform())` |
| `ocean(opções)` | O mar por espectro de vento, até o horizonte | `ocean({ wind: 9 }).add(new StandardMaterial()).add(seaWater()).add(new Transform())` |
| `shallowWater(opções, regras)` | Água rasa simulada num domínio em grade: frentes, remansos, molhar e secar | ver "Águas rasas" |
| `WaterBodies` | Os corpos rígidos boiam e são levados pela água | `new WaterBodies({ water: 'ocean' })` |
| `WaterQuery` | A altura, a profundidade e a correnteza em pontos dados | `new WaterQuery({ points: [[x, y, z]] })` |

A água é desenhada pela óptica traçada do motor (refração, reflexo, absorção pela distância na água, espalhamento do
meio, cáusticas): a cena precisa de uma `RayScene`.

## A costa em poucas linhas

```ts
const sun = new DirectionalLight({ direction: [-0.5, -0.45, -0.3, 0], intensity: 3, castShadow: true });
app.world.insert(sun);
app.world.insert(new Sky({ sun }));
app.world.insert(new RayScene());

const relief = { seed: 7 };
const network = waterNetwork(terrainRelief(relief), { seaLevel: 0, rain: 1.5 });
app.world.insert(network);
app.world.insert(
    terrain({ ...relief, water: network })
        .add(new StandardMaterial())
        .add(terrainMaterial({ water: true }))
        .add(new Transform()),
);
app.world.insert(freshWaters(network).add(new StandardMaterial()).add(freshWater()).add(new Transform()));
app.world.insert(ocean({ wind: 9, fetch: 150_000 }).add(new StandardMaterial()).add(seaWater()).add(new Transform()));
```

## O relevo

`terrain(opções)` devolve um `SetGraph` com a geometria e o colisor. O relevo é um campo em grade de vários níveis em
volta da câmera ativa: o nível 0 tem células de `nearResolution` (padrão 0,1 m), e cada nível seguinte dobra a célula, até
cobrir `extent` (padrão 16 km). A malha tem contagem fixa de triângulos; cada nível só é recalculado quando a câmera anda
duas células dele.

| Opção | Padrão | Significado |
|---|---|---|
| `seed` | 0 | A semente do relevo padrão: a mesma semente dá o mesmo relevo, também longe da origem |
| `layers` | montanhas de 600 m em 6 km, detalhe de 4 m em 60 m | As camadas: `{ amplitude, wavelength, octaves }` (m) |
| `height` | — | A regra de altura do autor (nós, ligações e a porta de saída), no lugar das camadas |
| `nearResolution`, `cells`, `extent` | 0,1 m, 256, 16 000 m | A célula sob a vista, as células por lado de cada nível, até onde vai |
| `collider` | `true` | O relevo é colisor (a mesma forma que se vê) |
| `water` | — | A rede de água que o escava (abaixo) |

`terrainMaterial(opções)` pinta pela altura e pela inclinação (areia, vegetação, terra alta, neve, rocha nas encostas);
com `water: true`, o leito dos rios e a margem molhada.

## A rede de água

`waterNetwork(relevo, opções)` calcula, num domínio quadrado fixo (`extent`, `resolution` células por lado):

1. o nível da água de cada célula — as depressões enchem até transbordar (os lagos);
2. para onde cada célula escoa e a vazão que passa por ela (a chuva acumulada: os rios);
3. o perfil de equilíbrio dos rios, das saídas para as nascentes (a declividade `steepness · Q^(−concavity)`), e o
   relevo escavado até ele, com as encostas no talude (`talus`);
4. de novo o nível e a vazão, sobre o chão escavado.

O cálculo se espalha por alguns segundos (`passesPerFrame` passadas por quadro, no máximo); enquanto ele corre, o relevo
aparece como é sem a rede. As saídas da água são as células abaixo de `seaLevel` e a borda do domínio.

| Opção | Padrão | Significado |
|---|---|---|
| `center`, `extent`, `resolution` | (0, 0), 16 000 m, 512 | O domínio |
| `seaLevel` | 0 | O nível do mar (m) |
| `rain` | 1 | A chuva que escoa (m por ano) |
| `springs` | — | As nascentes: `{ at: [x, z], flow }` (m³/s), cada uma na célula que contém o ponto |
| `steepness`, `concavity` | 0,015, 0,5 | A declividade de equilíbrio de um rio de 1 m³/s e o expoente dela |
| `talus` | 0,7 | A declividade das encostas |
| `riverFlow` | 0,25 | A vazão a partir da qual o escoamento é rio (m³/s) |
| `channelWidth`, `channelDepth` | 7, 0,6 | A largura e a profundidade do leito de um rio de 1 m³/s (crescem com √Q e Q^0,36) |
| `erosion` | `true` | Com `false`, só a rede é calculada: o relevo fica como é |

Com `terrain({ water })`, a altura do relevo é a da regra menos o que a água escavou, e nos rios o leito: o rio é a
curva que passa pelos meios dos caminhos entre as células, e o fundo só desce ao longo dele. `freshWaters(rede)` desenha
a superfície dos rios (o nível ao longo da curva) e dos lagos (o plano de cada um).

Os nós `waterNetworkNodes(rede)` (`cut`, `channel`, `standing`, `surface`, `stream`) leem a rede em qualquer regra; o
grafo que os usa é refeito no quadro em que a rede termina de ser calculada.

## O mar

`ocean(opções)` é um mar descrito pelo vento:

| Opção | Padrão | Significado |
|---|---|---|
| `wind`, `direction` | 8 m/s, (1, 0) | A velocidade do vento a 10 m da água e para onde ele sopra |
| `fetch` | 200 000 m | A pista: a distância em que o vento age |
| `depth` | 500 m | A profundidade ao largo |
| `level` | 0 | O nível da água em repouso |
| `choppiness` | 1 | O deslocamento horizontal das ondas (cristas agudas) |
| `seed`, `repeat` | 0, 1000 s | A semente das fases; o período em que o mar se repete no tempo |
| `nearResolution`, `cells`, `extent` | 0,25 m, 128, 30 000 m | A malha em anéis que o desenha |

As ondas são as do espectro de vento (JONSWAP com o fator de profundidade), somadas por transformada de Fourier em
quatro cascatas — lidas com uma mistura de três grades deslocadas (o mar não se repete em distância nenhuma) e no nível
de uma pirâmide de médias que o tamanho do pixel pede (as ondas menores que ele saem da normal e entram na rugosidade); o estado é função do tempo — o mesmo tempo e os mesmos parâmetros dão a mesma superfície. `seaWater()`
é o material: a interface, a absorção, o espalhamento, a normal das ondas por pixel e, como rugosidade, as ondas que o
pixel não representa. Os nós `nodes.water.oceanDisplacement`, `oceanHeight`, `oceanNormal`, `oceanRoughness` e
`oceanJacobian` leem as ondas em qualquer regra ou material.

## Águas rasas

`shallowWater(opções, regras)` simula a água sobre um chão num domínio retangular em grade: a profundidade e a
velocidade por célula, com a massa conservada. As regras são grafos de ponto (a posição em `graphArgument('position')`):

| Regra | Significado |
|---|---|
| `bed` | O chão (m) |
| `depth` | A profundidade inicial (m); sem ela, seco |
| `source` | A fonte de água por célula (m/s: chuva, nascente; negativa tira) |
| `level` | O nível imposto (a borda aberta: a foz, o mar); `NO_LEVEL` onde não há |

| Opção | Padrão | Significado |
|---|---|---|
| `resolution`, `cell`, `center` | [256, 256], 1 m, (0, 0) | O domínio |
| `step`, `stepsPerFrame` | 1/120 s, 2 | O passo de tempo e os passos por quadro; a onda mais rápida não pode atravessar meia célula num passo |
| `manning` | 0,03 | O atrito do fundo (0 = sem atrito) |

### Um trecho de rio do relevo

`riverReach(rede, relevo, opções)` põe um corpo de águas rasas sobre o relevo que a rede escavou: o chão de cada célula
é a altura do terreno ali (com o leito), a água começa no nível da rede, e nas células da borda do domínio o nível é
imposto — a água entra por onde o rio chega e sai por onde ele segue.

```ts
const reach = riverReach(network, relief, { center: [x, z], resolution: [192, 192], cell: 0.5 });
app.world.insert(reach.water);
app.world.insert(
    reach.surface.add(new StandardMaterial()).add(freshWater()).add(new Transform({ position: [...reach.water.center, 1] })),
);
// A água doce da rede não é desenhada dentro do trecho:
app.world.insert(freshWaters(network, { skip: reach.box }).add(new StandardMaterial()).add(freshWater()).add(new Transform()));
```

`shallowWaterSurface(corpo)` é a malha da superfície, com a água do próprio quadro; vai com `freshWater()` e um
`Transform` no centro do domínio (`corpo.center`). `shallowWaterNodes(corpo)` (`surface`, `stream`) leem a água numa
regra.

## Corpos na água e consultas

Com um `WaterBodies` na cena, cada corpo rígido com collider recebe o empuxo (o peso da água que desloca) e o arrasto (a
correnteza o leva). `water` escolhe a água: `'ocean'` ou `'shallow'`; `density` é a da água (1000; a do mar, 1025). O
corpo rígido tem amortecimento linear próprio (0,1 por segundo, o do ar): com `linearDamping: 0` só a água age.

`WaterQuery` responde, a cada quadro, a altura da superfície, a profundidade do ponto abaixo dela e a correnteza em até
16 pontos (`results`: um `vec4f` por ponto), para outros estágios ou para a aplicação ler de volta.

## A esteira dos corpos

Nas águas rasas o corpo mexe na água: a que ele desloca ao entrar sai para os lados e levanta a onda, e o arrasto a
empurra. Não há nada a declarar — basta o `WaterBodies({ water: 'shallow' })`. O corpo que já está na água quando a cena
começa não levanta onda.

## A queda e a espuma

Onde o leito cai de uma vez, a água sai pela borda na velocidade crítica, √(g h), e a vazão acima e abaixo da queda é a
mesma. A malha da superfície não tem face no degrau: a água que cai é a das partículas (`particleWater`, que a borda da queda aciona perto da vista).

A espuma é uma cobertura por célula das águas rasas: nasce na frente íngreme (a onda que arrebenta), na borda e na
base de uma queda e na água agitada da região de partículas; a correnteza a leva e ela se desfaz em uns 4 s. Para
desenhá-la, a malha da superfície leva o material com `freshWater({ foam: true })`.

## A água de partículas acionada

Onde um corpo toca as águas rasas perto da câmera, a água de uma caixa em volta do toque passa a ser de partículas — o
respingo, a coroa, as gotas — e volta a ser das águas rasas quando acalma. A água total é a mesma do começo ao fim, e a
onda atravessa a borda da caixa nos dois sentidos.

```ts
const lago = shallowWater({ resolution: [96, 96], cell: 0.25 }, { bed, depth });
app.world.insert(lago);
app.world.insert(
    shallowWaterSurface(lago)
        .add(new StandardMaterial())
        .add(freshWater())
        .add(new Transform({ position: [...lago.center, 1] })),
);
app.world.insert(new WaterBodies({ water: 'shallow' }));
// A água de partículas: até 20 000 partículas numa caixa de até 1 m de meio lado, com a aparência da água do lago.
const agua = particleWater(lago, { capacity: 20000, radius: 1, depth: 1, look: freshWater() });
for (const e of agua.entities) app.world.insert(e);
```

| Opção | O que é | Padrão |
|---|---|---|
| `capacity` | o orçamento de partículas; a caixa encolhe até ele a encher | 65 536 |
| `perSide` | partículas por lado de célula das águas rasas | 4 |
| `radius` | o meio lado da caixa (m), no máximo | 1,5 |
| `reach` | até que distância da câmera (m) um toque aciona a região | 30 |
| `calm` | o tempo (s) com a água parada depois do qual a região se desfaz | 2 |
| `depth` | a maior profundidade (m) onde a região pode nascer (dá os subpassos do solver) | 1 |
| `look` | a aparência da água de partículas (a mesma da água ampla) | — |
| `spray` | a espuma, o borrifo e as bolhas pelas partículas secundárias | não |

Sem toque não há partícula nenhuma e o solver não roda. O toque longe da câmera, ou com a região ocupada em outro
lugar, segue pela água ampla (a onda da esteira); o segundo caso emite `waterRegionDenied`. O domínio das partículas é
um por cena: a cena com esta água não declara outro `ParticlePhysics`.

## O que foi medido

| Medida | Resultado |
|---|---|
| Relevo de 26 km, 1,1 milhão de triângulos, voo a 83 m/s | nenhuma fresta; 0,56 ms de GPU por quadro para o grafo |
| Colisor do relevo | a menos de 2 mm da malha desenhada |
| Mar: altura significativa, período de pico, direção | +1,2 %, −0,3 %, −0,1° do espectro declarado |
| Mar: velocidade de fase | 0,1 % da relação de dispersão, em água funda e rasa |
| Mar visto de 2 km de altura | nenhuma repetição: autocorrelação −0,08 no lado da cascata das ondas médias |
| Rede de água | o nível só desce ao longo dos rios; a água que sai é a chuva do domínio |
| Águas rasas: rompimento de barragem | 0,36 % de Stoker; 0,65 % de Ritter |
| Águas rasas: rio | a mesma vazão em três seções (0,075 %) |
| Empuxo | a fração submersa a 0,2 % da razão das densidades |
| Esteira | uma balsa de 96 kg desloca 96,1 L; a onda a 2 m chega a 36 mm |
| Queda de 5 m | a vazão acima e abaixo a 0,19 %; a água sai pela borda a 1,91 m/s (a crítica: 1,91) |
| Espuma na queda | 1,00 na base, 0,43 a 5 m rio abaixo, 0,00 no trecho calmo de cima |
| Água de partículas: sem toque | nenhuma partícula, o solver parado |
| Água de partículas: pedra a 5 m da câmera | a região um quadro depois do toque; a onda a 3,09 m/s (√(g h) = 3,13) |
| Água de partículas: o ciclo inteiro | a água total varia 0,005 %; na borda, 0,01 cm de degrau em repouso |
| Água de partículas: custo | 16 mil partículas vivas: +1,95 ms de GPU; as mesmas num tanque: 4,10 ms |

## Limites de hoje

- A costa (relevo, mar e céu) custa de 42 a 48 ms de GPU por quadro a 1280 × 720 no perfil alto num M4: abaixo de 60
  quadros por segundo. Sem a óptica da água a cena custa 14 ms.
- As águas rasas vivem num domínio fixo declarado (um corpo por cena); ainda não acompanham a vista. No trecho de rio do
  relevo a vazão é a que o leito e a declividade dão com o nível da rede na borda, não a vazão da rede imposta.
- A região de partículas é uma só, nasce do toque de um corpo e só sobre as águas rasas (não sobre o mar por espectro);
  a quebra de onda e a base da queda ainda não a acionam. O momento das partículas devolvidas não volta às águas rasas.
- Com `spray`, as bolhas das partículas secundárias seguem subindo depois de a região se desfazer (uma coluna sobre
  o toque): por isso vem desligado.
- Longe da vista (além do `reach` da água de partículas) a água que cai da queda ainda não é desenhada: a malha acaba na borda e recomeça na base.
- Com a água ampla na cena o quadro é dominado pela óptica dela (82 ms de 125 ms na cena `pedra-no-lago` a 1280 × 720,
  perfil alto, com ou sem a região viva).
