---
title: Partículas — o molde, as famílias e os exemplos
description: Como o motor trata partículas (spec 047) — o sistema e a fonte, a vida, os atributos e a evolução, o desenho, a ponte com os volumes, o gás, as partículas que emitem luz, as forças entre pares, as ligações, a força elétrica de longo alcance e o campo de densidade amostrado; com os erros e os custos medidos.
---

# Partículas

Tudo o que é partícula no motor segue um molde só: um corpo de partículas num pool, uma vida por partícula, um estágio
que as faz evoluir na GPU e um material que diz como são desenhadas. As famílias mudam a regra de evolução, não o
molde.

| Família                         | Corpo                           | Quem evolui                 | Para quê                                   |
| ------------------------------- | ------------------------------- | --------------------------- | ------------------------------------------ |
| Efeito                          | `ParticleSystem`                | `EmitterFlow`               | faíscas, poeira, chuva, brasas             |
| Fluido                          | `FluidBody`                     | `SPHFlow`, `PBFFlow`, `MPMFlow` | água, lama, areia                      |
| Gás                             | `GasVolume` (grade) + partículas | `GasFlow`                  | fumaça e fogo                              |
| Pares                           | `PairBody`                      | `PairFlow`                  | átomos, moléculas, grãos carregados        |
| Amostra de um campo             | `ParticleSystem({ sample })`    | `EmitterFlow` (caminhante)  | orbitais, nuvens de probabilidade          |

Os fluidos têm guia próprio ([Métodos de simulação de partículas](./metodos_simulacao_particulas.md)); este cobre o
resto. Os números vêm dos smokes da spec 047 num Mac com chip M4; os tempos são de GPU, e a fração é do quadro de 60 Hz
(16,7 ms).

## 1. O molde

**O sistema** (`ParticleSystem`) guarda as partículas: uma faixa de `capacity` lugares num pool, usada em anel.
Quando o anel enche, `whenFull: 'oldest'` substitui a mais velha (padrão) e `'wait'` não faz nascer; os dois casos são
contados no registro do sistema (`replaced`, `unborn`).

**A fonte** (`ParticleSource`) faz nascer num sistema: `rate` partículas por segundo, com `lifetime` segundos de vida,
numa forma (`shape`) ou por uma função do autor (`EmitFunction`). Várias fontes podem apontar o mesmo sistema. Uma
rajada (`burst: { count, at }`) faz nascer `count` partículas juntas no instante `at`; se ele passou antes de a
fonte rodar (`at: 0`, ou a fonte criada depois), elas nascem no primeiro passo em que a fonte roda.

**A vida** (`ParticleLife`) é um registro por partícula — idade, duração, semente e a marca de viva — no mesmo lugar
dela, em todos os pools de partículas (efeito, fluidos, pares). A partícula morre por idade, por condição do autor, por
sair da região do sistema ou no contato.

**O desenho** é do material anexado à entidade do sistema (seção 3).

```ts
const system = new ParticleSystem({ capacity: 8192, attributes: ['color', 'size'] });
world.insert(system.add(new PointSpriteMaterial({ radius: 0.02 })).add(new Transform()));
world.insert(
    new ParticleSource({
        target: system,
        rate: 400,
        lifetime: 2,
        shape: new ConeEmitterShape([0, 0, 0], [0, 1, 0], Math.PI / 8, 3),
    }).add(new Transform()),
);
```

Regras do molde que valem para todas as famílias:

- Nada é feito na CPU por quadro: a CPU declara, a GPU faz nascer, evolui, colide, ordena e desenha.
- A partícula com vida zero ou negativa não nasce.
- A rajada nasce no passo exato do instante dela; use `at` de alguns passos (0,05 s ou mais) — em `at: 0` a fonte ainda
  não está pronta e a rajada se perde (pendência C37).

## 2. Atributos, evolução, fontes e colisão

**Atributos do autor** (`attributes`): nomes prontos — `color`, `size`, `rotation`, `temperature`, `charge`,
`species` — ou um mapa nome → tipo. Ficam num pool do layout, no lugar da partícula.

**A evolução** (`UpdateFunction`, o ponto `particle_update`) é uma função WGSL por sistema, anexada à entidade dele:
recebe a partícula depois da gravidade e dos campos de força e devolve a velocidade, os atributos e a morte.

```wgsl
fn particle_update_fn(p: ParticleView, data: UpdateFnParams) -> ParticleChange {
    var change = particle_keep(p);
    change.attributes.size = mix(0.05, 0.0, p.age / p.duration);
    return change;
}
```

**Fontes**: ponto, esfera, cone, caixa, malha (pela área dos triângulos), volume (pela densidade de um `FogVolume`),
subemissor (cada partícula de outro sistema emite), evento de colisão, e a torneira (a fonte que emite dentro de um
fluido com reserva).

**Colisão**: as partículas de efeito colidem com os colisores da cena ([Colisões](./colisoes.md)). O sistema declara o
que faz no toque — `onHit: 'bounce'` (com o material do sistema combinado com o do sólido), `'die'` ou `'stick'` — e
pode gerar eventos de colisão, que outra fonte consome.

## 3. O desenho

O material anexado ao sistema decide o desenho; cor, tamanho e giro por partícula vêm dos atributos.

| Material                       | O que desenha                                                        |
| ------------------------------ | -------------------------------------------------------------------- |
| `PointSpriteMaterial`          | uma esfera pequena por partícula                                     |
| `ParticleBillboardMaterial`    | um cartão voltado à câmera, com um material de superfície            |
| `ParticleTransparentMaterial`  | o cartão misturado, depois dos opacos, de trás para a frente         |
| `ParticleMeshMaterial`         | uma malha por partícula                                              |
| `ParticleTrailMaterial`        | uma fita pelo caminho da partícula                                   |

Custos medidos:

- Ordenar as transparentes: 0,96 ms com 100 mil partículas, 2,22 ms com 1 milhão. Acima do orçamento do quadro
  (1 048 576 partículas) os corpos que não cabem vão a uma mistura que não depende da ordem (difere 4,9 % da ordenada
  no caso de dois cartões sobrepostos).
- 1 milhão de partículas de efeito com colisão e desenho: 7,31 ms (43,8 % do quadro).

Limites: a sombra e os raios veem a esfera do material, não o recorte do cartão nem a malha; as transparentes são
ordenadas dentro de cada corpo, não entre corpos.

## 4. Partículas e volumes

Um `FogVolume` com grade guarda densidade, temperatura e cor por célula. Três peças ligam partículas e volumes:

- **Depósito** (`ParticleDeposit({ from, to, fields, amount })`): as partículas vivas de um sistema escrevem na grade
  a cada quadro. A massa da grade é a das partículas (0,000 % de diferença no smoke `particleVolume`).
- **Fonte** (`VolumeEmitterShape`): as partículas nascem onde o volume é denso.
- **Campo de força** (`VolumeField`): empurra contra o gradiente da densidade e para cima pela temperatura.

O campo e a fonte leem a grade do quadro anterior (um quadro de atraso).

## 5. Gás, fumaça e fogo

O `GasVolume` é um fluido em grade sobre a caixa de um `FogVolume`: velocidade nas faces dos voxels, fumaça e calor no
centro, em blocos de 8³ voxels só onde há fumaça ou calor. As partículas são as fontes (pelo depósito) e os traçadores
(`GasField`). A imagem é a do volume de névoa: a fumaça recebe luz e projeta sombra; quente, emite.

```ts
const fog = new FogVolume({ shape: { box: [2, 3, 2] }, center: [0, 1.5, 0], density: { grid: { size: [64, 96, 64], full: true } } });
const gas = new GasVolume({ volume: fog, voxel: 2 / 64, buoyancy: 1, vorticity: 0.3 });
world.insert(fog);
world.insert(gas);
world.insert(new ParticleDeposit({ from: embers, to: gas, fields: ['density', 'temperature'], amount: 0.001 }));
```

Erros e custos medidos (smoke `smoke`):

| Medida                                              | Valor                          |
| --------------------------------------------------- | ------------------------------ |
| Massa contra o que a fonte deu                      | −0,11 % (parada), −0,13 % (andando) |
| Massa com a fonte desligada, em 20 passos           | 0,045 %                        |
| Divergência que sobra                               | 0,012 % da velocidade máxima   |
| GPU contra a referência de CPU, 20 passos           | 0,006 % (velocidade e fumaça), 0,0095 % (calor) |
| Passo do gás                                        | 1,83 ms (11 %); 3,06 ms com o dobro da resolução |
| Memória                                             | 72,7 bytes por voxel           |

Limites: um passo por quadro; a fumaça que anda mais de um bloco (8 voxels) num passo sai dos blocos alocados; os
traçadores leem a velocidade do passo anterior.

## 6. Partículas que emitem luz

Com `PointSpriteMaterial({ emission })` cada partícula ilumina a cena, pela cor dela ou pela temperatura (corpo negro).
Não há uma luz declarada por partícula: elas entram no sorteio dos emissores da iluminação global.

Medido (smoke `embers`): a luz do chão a 2,5 % da soma exata com mil brasas paradas e 1,0 % com cem mil; cem mil
custam 0,48 ms a mais que mil (2,9 % do quadro); a cintilação fica em 0,13 %.

Limites: só o `PointSpriteMaterial` emite; a luz rebatida não vê a brasa como superfície, só como ponto.

## 7. Forças entre pares

Para átomos, moléculas e grãos: cada partícula é de uma **espécie** (massa, carga, raio), e as forças valem por par de
espécies.

- `Species` — a espécie.
- `PairDomain` — a caixa, os limites (paredes ou periódicos por eixo), o passo de tempo e quantos passos por quadro.
- `PairInteraction` — entre duas espécies: `'lennardJones'`, `'coulomb'` (de curto alcance), `'heat'` (troca de
  calor), ou uma função do autor (o ponto `pair_force`).
- `PairBody` — as partículas.
- `Thermostat` — opcional: leva o sistema à temperatura alvo (Langevin). Sem ele, a energia se conserva.

```ts
const argon = new Species({ mass: 1 });
const domain = new PairDomain({ species: [argon], size: [10.9, 10.9, 10.9], periodic: true, timeStep: 0.005, stepsPerFrame: 25, skin: 1.5 });
world.insert(domain);
world.insert(new PairInteraction({ a: argon, b: argon, kind: 'lennardJones', epsilon: 1, sigma: 1, cutoff: 3 }));
world.insert(new PairBody({ domain, species: argon, positions, velocities }));
world.insert(new Thermostat({ temperature: 0.85, friction: 2, boltzmann: 1 }));
world.insert(new EnergyMeter());
```

A integração é o Verlet de velocidade. A energia cinética e a dos pares saem pela série de energia do corpo
(`resources.read(corpo, 'energy')`), e `corpo.temperature(cinética)` dá a temperatura.

Dois avisos do motor ajudam a acertar os números:

- **Passo estável**: o motor calcula o passo estável pelas massas, cargas e rigidezes (o período da vibração mais
  rápida sobre 40) e avisa quando o passo pedido passa dele.
- **Folga da grade de vizinhos** (`skin`): a grade é refeita uma vez por quadro; se uma partícula anda num quadro mais
  que meia folga, pares podem ficar de fora, e o motor avisa. Diminua `stepsPerFrame` ou aumente `skin`.

Erros medidos (smoke `molecules`; o líquido de Lennard-Jones dos resultados de referência do NIST, mil partículas):

| Medida                                                    | Valor            | Limite |
| --------------------------------------------------------- | ---------------- | ------ |
| Temperatura com o termostato                              | 0,08 % a 1,4 % abaixo da alvo | 2 % |
| Desvio da energia em 100 mil passos, sem termostato       | 0,004 % a 0,009 % | 0,2 % |
| Energia potencial por partícula contra a publicada        | 0,02 % a 0,09 %  | 1 %    |
| Distribuição de distâncias contra a simulação de 64 bits  | 0,05             | 0,12   |

Os 100 mil passos de mil partículas levam cerca de 80 s. Limite: 16 espécies por domínio.

No desenho, cada partícula sai com a cor da espécie dela (`Species({ color: [r, g, b] })`, branco sem ela), que
multiplica a do material do corpo. O raio é o do material, igual para todas.

## 8. Ligações, exclusões e ligações rígidas

As ligações de dentro de um corpo vão nas opções dele; as partículas ligadas deixam de interagir pelo par (as
exclusões, até `exclusionReach` ligações de distância; padrão 2).

```ts
new PairBody({
    domain,
    species,
    positions,
    bonds: { pairs: [0, 1, 0, 2], restLength: 1.012, stiffness: 1059 },
    angles: { triples: [1, 0, 2], restAngle: 1.976, stiffness: 75.9 },
    torsions: { quads: [0, 1, 2, 3], stiffness: 1, multiplicity: 3 },
    exclusionReach: 2,
});
```

- Distância: ½·k·(d − d₀)². Ângulo: ½·k·(θ − θ₀)². Torção: k·(1 + cos(n·φ − φ₀)).
- `bonds.rigid: true` mantém a distância como restrição em vez de força (a ligação não vibra, e o passo pode ser
  maior). Vale para todas as ligações de distância do corpo.
- `Bond`, `Angle` e `Torsion` são as ligações avulsas, entre partículas de corpos diferentes. Elas não derivam
  exclusões e não podem ser rígidas.
- A ligação com uma partícula morta deixa de agir.

Medido (smoke `molecules`):

- Cadeia de mil unidades: a energia a 0,0002 % da conta de 64 bits; em 10 mil passos a energia desvia 0,06 % da
  cinética.
- Ligações rígidas (512 moléculas de dois átomos, 5 mil passos): o comprimento sai no máximo 1,3·10⁻⁶; a energia
  desvia 0,26 % da cinética.

Limites: 32 exclusões por partícula; 16 cores de ligações rígidas por corpo. **Com ligações rígidas, mantenha as
coordenadas pequenas**: o arredondamento da posição em float32 dividido pelo passo vira ruído de velocidade — numa
cadeia de 400 unidades de comprimento a energia derivou 11 % a 20 % em 5 mil passos; numa caixa de 13 unidades,
0,26 %.

## 9. Força elétrica de longo alcance

Com um `ElectricLongRange` na cena, todas as cargas do domínio interagem pela lei de Coulomb sem corte. A soma é feita
por árvore: os grupos distantes valem pela carga, pelo dipolo e pelo quadrupolo do grupo. O **ângulo de abertura**
(`openingAngle`) troca erro por custo. Não use junto uma `PairInteraction` `'coulomb'` entre as mesmas espécies (a força
contaria duas vezes).

Erro da força contra a conta de 64 bits (smoke `molecules`):

| Ângulo de abertura | Cargas soltas (2000), contra a soma direta | Água periódica (64 moléculas), contra Ewald |
| ------------------ | ------------------------------------------ | ------------------------------------------- |
| 0,8                | 4,0 % (188 nós por partícula)              | —                                           |
| 0,5 (padrão)       | 0,73 % (483)                               | 9,4 % (452)                                 |
| 0,3                | 0,12 % (1089)                              | 2,9 % (1144)                                |
| 0,2                | —                                          | 1,3 % (2475)                                |
| 0 (soma direta)    | 0,003 % (3999)                             | 0,97 % (10 341)                             |

Como escolher:

- **Cargas soltas** (plasma, grãos carregados): o padrão 0,5 dá menos de 1 %.
- **Moléculas neutras** (água): use 0,3 ou menos. As cargas de uma molécula quase se cancelam, e o erro relativo da
  árvore cresce.
- **Domínio periódico**: entram só as imagens vizinhas da caixa, mais o termo do dipolo da caixa (com os três eixos
  periódicos). O piso do erro é 1 %. A soma em malha (Ewald) não existe ainda.

Exemplo medido: 216 moléculas de água flexível (modelo SPC/Fw) a 298 K, com abertura 0,3 — ligação O–H 1,0312 Å, ângulo
H–O–H 107,72°, dipolo 2,393 D; os valores publicados do modelo são 1,031 Å, 107,69° e 2,39 D. Os 10 mil passos levam
32 s.

## 10. Campo de densidade amostrado

Um campo de densidade é uma função do autor (`DensityFieldFunction`, o ponto `density_field`) que devolve uma amplitude
ψ; a densidade é |ψ|². Anexada a um `ParticleSystem` com a opção `sample`, as partículas vivas se distribuem como a
densidade, e a fase de ψ vai na cor.

```ts
const orbital = new HydrogenOrbital({ n: 2, l: 1, m: 0, real: true });
const system = new ParticleSystem({ capacity: 1_000_000, collision: false, sample: { stepSize: 0.5 * orbital.meanRadius } });
world.insert(system.add(orbital).add(new PointSpriteMaterial()).add(new Transform()));
world.insert(
    new ParticleSource({ target: system, rate: 0, lifetime: 1e6, burst: { count: 1_000_000, at: 0 }, shape: new SphereEmitterShape(orbital.meanRadius, [0, 0, 0], 0) }).add(new Transform()),
);
world.insert(new GravityField({ acceleration: [0, 0, 0, 0] }));
```

- `HydrogenOrbital({ n, l, m, bohr, real })` — as funções de onda do hidrogênio, n até 8.
- `OrbitalMix({ a, b, weight, rate })` — dois estados somados; a densidade oscila na frequência da diferença das
  energias.
- `orbital.fog(ganho)` — o mesmo campo como densidade de um `FogVolume`.
- `DensitySurface({ level, size, center })` — o mesmo campo como superfície de nível (ver abaixo).
- `sample.stepSize` — o tamanho do salto: da ordem do tamanho dos detalhes do campo (metade do raio médio do orbital
  funciona). `sample.steps` — os saltos por passo (padrão 1).

Medido (smoke `orbitals`, 1 milhão de partículas, 2 s):

| Orbital | Distribuição radial | Distribuição angular | Raio médio (analítico) |
| ------- | ------------------- | -------------------- | ---------------------- |
| 1s      | 0,0023              | 0,0025               | 1,497 (1,5)            |
| 2p      | 0,0024              | 0,0023               | 4,998 (5)              |
| 3d      | 0,0024              | 0,0026               | 10,494 (10,5)          |

As distâncias são de variação total contra a distribuição analítica (limiar 0,03). A distribuição entra no limiar com
14 a 16 saltos; o passe do caminhante custa 0,46 ms com 1 milhão de partículas (2,7 % do quadro).

Para um campo que muda no tempo, um salto por passo não basta: a mistura de 1s e 2p a um ciclo por segundo, com 16
saltos por passo, segue o campo com 96 % da amplitude analítica e o período a 0,2 % do esperado.

### A superfície de nível

A `DensitySurface` na entidade da função, com uma função `material`, desenha a superfície onde |ψ|² vale `level`:

```ts
const BOHR = 0.07;
const peak = (4 * 6 ** 4 * Math.exp(-4)) / (81 ** 2 * 6 * Math.PI * BOHR ** 3);
world.insert(
    new HydrogenOrbital({ n: 3, l: 2, m: 0, bohr: BOHR, real: true })
        .add(new DensitySurface({ level: 0.1 * peak, size: [2, 2, 2.4], center: [0, 1.2, 0] }))
        .add(new MaterialFunction({ graph: vidro })),
);
```

Ela entra no campo dos fluidos (`FluidField`) como um corpo a mais: a mesma grade de distância, a mesma malha e o mesmo
material por raios da superfície da água (refração, sombra, cáusticas). A densidade é avaliada em cada voxel dos blocos
da caixa `size` em que ela chega ao nível, a cada passo da física — a superfície segue o campo que muda no tempo.

- `level` está na unidade de |ψ|² (para as funções do hidrogênio, 1/m³ com `bohr` em metros).
- A resolução é a do campo: o voxel mede meio espaçamento de partícula do `ParticlePhysics` da cena (2,5 cm sem ele).
- A `DensitySurface` não muda depois de criada; para outra caixa ou outro nível, troca-se o recurso na entidade.
- Um bloco do campo (8 voxels de lado) tem um dono só: onde há água, a superfície de nível é cortada.

Medido (smoke `orbitals`, caso `superficie`, voxel de 2,5 cm): a do 1s sai na esfera do raio analítico a 0,09 voxel no
pior de 200 pontos; a do 2p são dois lobos iguais, com o plano do nó de fora.

## 11. Onde olhar

| Assunto                         | Código                                         | Smoke              |
| ------------------------------- | ---------------------------------------------- | ------------------ |
| Sistema, fonte, vida, evolução  | `src/elements/particles/`                      | `particleEffects`  |
| Desenho                         | `src/elements/particles/` (materiais)          | `particleCost`     |
| Depósito, volume                | `src/elements/particles/deposit/`              | `particleVolume`   |
| Gás                             | `src/elements/particles/gas/`                  | `smoke`            |
| Emissão de luz                  | `PointSpriteMaterial`                          | `embers`           |
| Pares, ligações, longo alcance  | `src/elements/particles/pairs/`                | `molecules`        |
| Campo de densidade, orbitais    | `src/elements/particles/sampling/`             | `orbitals`         |
| Referências de 64 bits          | `src/elements/particles/reference/`            | —                  |
