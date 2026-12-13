---
sidebar_position: 10
title: Physics Flows
---

# Physics Flows

A Clay Engine roda **toda a física na GPU** via compute shaders. Não há fallback CPU. Cada categoria de simulação é um `Flow` registrado por factory com o `bodyType` do seu pool; a Camada 2 o instancia quando o primeiro body do tipo entra na cena (ver [Flows](./flows.md)).

## Criando bodies — vocabulário de domínio (recomendado)

Há **três** classes de body — `RigidBody`, `SoftBody` e `FluidBody`. A forma recomendada de criá-los é o
**construtor de domínio**: você fala em massa, atrito, forma e algoritmo — o motor deriva o layout do struct
GPU (`pos.w`, `mat_props`, `body_shape`, `I_inv`) internamente, anexa o colisor coerente, e o **Flow do algoritmo
entra em cena sozinho** ao inserir o body. Mesmo padrão de `StandardMaterial`/`BoxGeometry`.

```typescript
import { RigidBody, SoftBody, FluidBody } from 'webgpu-engine';

// Corpo rígido dinâmico (LCP) — colisor + Transform anexados automaticamente
const ball = new RigidBody({ shape: 'sphere', radius: 0.4, mass: 1, friction: 0.3, restitution: 0.45 });

// Soft body (XPBD): um corpo com N partículas em arrays (x, y, z por partícula); pos.w recebe invMass de mass
const rope = new SoftBody({ algorithm: 'XPBD', position: [0, 2, 0, 0, 1.8, 0], mass: [0, 1] });

// Fluido (SPH/PBF/MPM): um corpo com N partículas
const water = new FluidBody({ algorithm: 'SPH', position: blockOfPositions });
```

**Corpos de partículas são contêineres** (spec 008): `FluidBody` e `SoftBody` são **um** Resource com N partículas
numa faixa contígua do pool do algoritmo (a ordem das partículas é a dos arrays); `mass` e `velocity` vêm por partícula
ou como valor único. O estado é da simulação depois da inserção: para lê-lo na CPU,
`app.resources.read(corpo, 'body')` devolve o dado por campo. Um corpo removido libera a faixa inteira (os slots ficam
fora da simulação e da busca de vizinhança). A busca de vizinhança do SPH e do PBF tem o tamanho do pool: `NEIGHBOR_SEARCH_BASE_PARTICLES`
(131 072) partículas, dobrando quando o pool passa disso, até o que uma ligação de storage do adaptador comporta (mais
de 8 milhões com 4 GiB por ligação); acima disso, erro com o teto do adaptador.

**Desenho.** Com `PointSpriteMaterial` na entidade, o corpo é desenhado como esferas pelo `ParticleFlow`, que lê as
posições direto do pool (sem cópia nem leitura de volta). Um `SoftBody({ surface: { triangles } })` vira malha: a
`SurfaceGeometry` dele é recalculada na GPU a cada quadro e desenhada com o material de superfície da entidade (e um
`Transform`), com sombra. Com uma função `material` e sem material de desenho (spec 034: o dielétrico do grafo, o
mesmo do vidro), o fluido vira água contínua — superfície pelo campo dos fluidos, traçada com refração, absorção por
metro e reflexão com Fresnel — sem mudar a simulação. Para trocar a aparência de um corpo vivo: `world.detach(corpo, materialAntigo)` e `world.attach(corpo, materialNovo)`.

O PBF calcula os substeps pelo passo estável da física (`ParticlePhysics.pbfStableDt`: a calibração de 5 cm a 60 Hz
escalada por (h / 0,1)²): 1 substep a 5 cm, 4 a 2,5 cm.

**Coesão, adesão e viscosidade (spec 030).** A física do líquido é declarada no `ParticlePhysics` (um por cena):

| Campo       | Padrão | Efeito                                                                                                                            |
| ----------- | ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `cohesion`  | 0      | Tensão superficial de Akinci et al. 2013 (SPH e PBF): gotas arredondadas, jatos que se partem, borda que se fecha                 |
| `adhesion`  | 0      | Atração às fronteiras sólidas (limites do domínio e colliders plano/caixa/esfera): menisco, gota que gruda e escorre devagar      |
| `xsph`      | 0,05   | Suavização de velocidade XSPH do SPH e do PBF (antes uma constante dos solvers)                                                  |
| `viscosity` | 0,01   | Viscosidade dinâmica (Pa·s) — agora também no MPM fluido (tensão `J μ (C + Cᵀ)` pela matriz afim do APIC)                       |

`cohesion` e `adhesion` são adimensionais: 1 dá à partícula de borda (ou encostada na fronteira) uma aceleração da ordem
de g. As referências calibradas para água em cenas de 2–5 cm são `ParticlePhysics.WATER_COHESION` (3) e
`ParticlePhysics.WATER_ADHESION` (8). Com os dois em zero, nada muda: as trajetórias são as mesmas, bit a bit. Os
valores podem mudar em execução (`material.data.cohesion = …`), com efeito no passo seguinte. Coesão e adesão fortes
pedem mais substeps (oscilação 0,4 √(s / (valor · g))), até 4× os do solver; acima disso, são grampeadas com um aviso
único por material.

```typescript
app.world.insert(new ParticlePhysics({
    particleSpacing: 0.025,
    cohesion: ParticlePhysics.WATER_COHESION,
    adhesion: ParticlePhysics.WATER_ADHESION,
}));
```

Nenhum `schema`, `vec4` cru ou `flows.register` manual é necessário: os solvers padrão já estão registrados por
factory (`DEFAULT_SOLVER_REGISTRATIONS`, pelos defaults da `Application`) e, ao `world.insert(body)`, a C2 cria o
pool e instancia o Flow do algoritmo.

### Forma crua (avançado)

Para tuning de baixo nível, o construtor aceita `{ schema, data }` diretamente — controle total do struct,
sem derivações. Coexiste com a forma de domínio na mesma cena (produz o mesmo `Resource`):

```typescript
import { FluidBody, MPMFluidSchema } from 'webgpu-engine';
// count partículas, dado por campo do schema (fieldElements números por partícula)
const drop = new FluidBody({ schema: MPMFluidSchema, count: 1, data: { pos: [0, 0.5, 0, 0] } });
```

Os nomes de campo de cada schema (`pos`, `vel`, `F_col0…`) estão na definição do schema — veja a
[API Reference](/docs/api/README.md) e `src/elements/physics/bodies/schemas/`.

## Mapa Body → Schema → Flow

| Body class   | Schema (pool key)    | Flow registrado | Algoritmo                        |
|--------------|----------------------|-----------------|----------------------------------|
| `RigidBody`  | `LCPSchema`          | `LCPFlow`       | LCP solver + position projection |
| `SoftBody`   | `XPBDSoftSchema`     | `XPBDFlow`      | Position-Based Dynamics (XPBD)   |
| `SoftBody`   | `FEMSchema`          | `FEMFlow`       | FEM tetraedral Neo-Hookeano      |
| `SoftBody`   | `MPMSoftSchema`      | `MPMFlow`       | Material Point Method (soft)     |
| `FluidBody`  | `SPHSchema`          | `SPHFlow`       | WCSPH                            |
| `FluidBody`  | `PBFSchema`          | `PBFFlow`       | Position-Based Fluids            |
| `FluidBody`  | `MPMFluidSchema`     | `MPMFlow`       | Material Point Method (snow)     |
| `DistanceConstraint` | `DistanceConstraint` | *(consumido por `XPBDFlow.constraintPoolKey`)* | Constraint XPBD escalar (`{ a: { body, index }, b }`; internas: `SoftBody({ edges })`) |

> A pool key default de cada flow corresponde ao schema homônimo (ex.: `MPMFlow.bodyType` default `'MPMFluidSchema'`). Para coexistir duas pools do mesmo algoritmo (ex.: MPM soft e MPM fluido no mesmo frame), use schemas distintos.

## Receita: corda com XPBD (arestas internas)

```typescript
import {
    Application, Camera, GravityField, SoftBody, DistanceConstraint, Transform, XPBDFlow, XPBDSoftSchema,
} from 'webgpu-engine';

const app = await Application.create({ canvas });
app.world.insert(
    new Camera().add(new Transform({ position: [0, 1, 5, 1], rotation: Transform.lookRotation([0, 1, 5], [0, 1, 0]) })),
);
app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));

// Substitui o XPBDFlow padrão apenas para tunar solverIters/substeps (sem isto, o padrão
// é instanciado com defaults quando o primeiro SoftBody XPBD entra na cena).
app.flows.override(
    XPBDSoftSchema.name,
    (ctx) => new XPBDFlow(ctx, { constraintPoolKey: 'DistanceConstraint', solverIters: 4 }),
    { type: 'XPBDTuned', phase: 'physics' },
);

// Um corpo: 10 partículas em coluna (mass 0 ⇒ fixa) e 9 arestas internas entre consecutivas (índices locais).
const N = 10;
const REST = 0.2;
const links = Array.from({ length: N - 1 }, (_, i) => i);
const rope = new SoftBody({
    algorithm: 'XPBD',
    position: Array.from({ length: N }, (_, i) => [0, 2 - i * REST, 0]).flat(),
    mass: Array.from({ length: N }, (_, i) => (i === 0 ? 0 : 1)),
    edges: { a: links, b: links.map((i) => i + 1), restLength: links.map(() => REST), compliance: 0 },
});
app.world.insert(rope);
// Restrição entre corpos (mesmo pool): partículas por { body, index } — a C2 resolve o slot.
const other = new SoftBody({ algorithm: 'XPBD', position: [0.3, 2, 0], mass: 1 });
app.world.insert(other);
app.world.insert(new DistanceConstraint({ a: { body: rope, index: N - 1 }, b: { body: other, index: 0 }, restLength: 0.3 }));
app.start();
```

## Receita: snow material com MPM

```typescript
import { Application, FluidBody, GravityField, ParticlePhysics, PointSpriteMaterial } from 'webgpu-engine';

const app = await Application.create({ canvas });
app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));

// A grade do MPM vem da física das partículas (slot opcional do MPMFlow): domínio e
// espaçamento definem origem, células por eixo e aresta da célula (2 × espaçamento).
app.world.insert(new ParticlePhysics({
    particleSpacing: 0.05,
    domainMin: [-1.6, -1.6, -1.6],
    domainMax: [1.6, 1.6, 1.6],
}));

// Esfera de 200 partículas num corpo (FluidBody 'MPM' → pool roteia ao MPMFlow)
const position: number[] = [];
for (let i = 0; i < 200; i++) {
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.random() * Math.PI;
    const r = 0.3 * Math.cbrt(Math.random());
    position.push(r * Math.sin(phi) * Math.cos(theta), 0.5 + r * Math.cos(phi), r * Math.sin(phi) * Math.sin(theta));
}
app.world.insert(new FluidBody({ algorithm: 'MPM', position }).add(new PointSpriteMaterial({ radius: 0.025 })));
app.start();
```

## Corpos rígidos: broadphase e pose na GPU

- **A fase de contato** é a da cena de colisão (spec 046; ver [Colisões](./colisoes.md)): os pares candidatos saem da
  tabela das formas (pela grade das formas, pela varredura ou pela árvore — a cena escolhe), uma vez por passo, e cada
  classe de par tem o seu programa de fase estreita por despacho indireto. `new LCPFlow(ctx, { maxPairsPerBody })`
  (padrão 64) limita a lista de pares por corpo e classe; o excedente é contado e avisado, nunca perdido em silêncio.
- **Pose na GPU**: o LCP publica posição e rotação de cada corpo direto no pool `Transform` (o conjunto declara
  `owns`) — nenhuma leitura de volta por quadro. Mutar o `Transform` de um corpo dinâmico é ignorado com aviso; para
  ver a pose na CPU, leia sob demanda:

```typescript
const pose = await app.resources.read(ball.attached.find((p) => p instanceof Transform)!);
console.log(pose?.position); // a do último quadro enviado
const poses = await app.resources.readAll(transforms); // um lote: uma cópia por faixa contígua e uma leitura
```

## Energia dos corpos rígidos (spec 037)

Com um `EnergyMeter` na cena, o `EnergyFlow` (fase `physics`, depois dos solvers) grava a cada passo de física a energia
de cada corpo rígido do LCP numa **série temporal** — o canal `BodyEnergy` (8 fatias, no slot do corpo; ver
[Flows — séries temporais](./flows.md)):

| Campo       | O quê                                                                                  |
| ----------- | -------------------------------------------------------------------------------------- |
| `kinetic`   | ½·m·\|v\|² + ½·ω_cᵀ·I·ω_c (ω no mundo levado ao corpo; I a diagonal; eixo travado: 0) |
| `potential` | −m·g·x no campo uniforme do `GravityField` (sem ele, 0, −9,81, 0)                       |
| `power`     | (E do passo anterior − E)/dt: a potência dissipada no passo (W)                         |
| `window`    | E de 7 passos atrás − E: a energia dissipada na janela (J)                              |

`power` e `window` valem 0 enquanto a série não tem a fatia de que precisam. O anel gira só nos quadros com passo de
física: a série segue o tempo simulado. Leitura na CPU: `await app.resources.read(corpo, 'energy')` (a fatia mais
recente). Sem o medidor, nada é alocado nem calculado. A referência f64 está em `physics/reference/energy.ts`; o smoke
`energy` confere a conta contra ela (48u) e a potência e a janela contra a solução analítica do amortecimento do LCP
(v ← v·(1 − k·dt) por passo).

```ts
app.world.insert(new EnergyMeter());
const ball = new RigidBody({ shape: 'sphere', radius: 0.5, mass: 2, position: [0, 4, 0] });
app.world.insert(ball);
app.step(1 / 60, 60);
const { kinetic, potential, power, window } = (await app.resources.read(ball, 'energy'))!;
```

## Energia dos corpos moles (spec 037)

O mesmo `EnergyMeter` liga a série dos corpos moles: o `SoftEnergyFlow` (fase `physics`, depois de todos os solvers)
grava a cada passo de física a energia de cada `SoftBody` no canal `SoftBodyEnergy` (8 fatias, um registro por corpo):

| Campo       | O quê                                                                                                      |
| ----------- | ---------------------------------------------------------------------------------------------------------- |
| `kinetic`   | Σ ½·m·\|v\|² das partículas (partícula fixa, de massa 0, fica fora)                                         |
| `potential` | Σ −m·g·x no campo uniforme do `GravityField` (os demais campos de força não entram)                          |
| `elastic`   | XPBD: Σ ½·C²/α das arestas do corpo com α > 0; MPM: Σ V₀·ψ(F), Neo-Hookean do `ParticlePhysics`; FEM: a dos tetraedros |
| `power`     | (E do passo anterior − E)/dt, E = cinética + potencial + elástica (W)                                      |
| `window`    | E de 7 passos atrás − E (J)                                                                                |

- **XPBD**: C = |pⱼ − pᵢ| − repouso; ½·C²/α é a energia de que o XPBD com complacência α é a minimização. Aresta com
  α = 0 é restrição rígida, sem energia definida: não entra. Restrições entre corpos (`DistanceConstraint` à parte) não
  entram na energia de nenhum corpo.
- **MPM**: ψ = μ/2·(tr FᵀF − 3) − μ·ln J + λ/2·(ln J)², o mesmo modelo do P2G, com a massa, o volume de repouso e μ, λ
  do `ParticlePhysics` da cena.
- **FEM**: Σ V·(μ/2·(tr FᵀF − 3) + λ/2·((det F − 1 − μ/λ)² − (μ/λ)²)) dos tetraedros do corpo, o Neo-Hookeano estável
  que o solve minimiza (zero no repouso); sem `tetrahedra`, 0.

Cada corpo declara a sua faixa (`SoftBodyRange`: as partículas, as arestas, o algoritmo e os blocos, com os inícios
resolvidos pela C2) e blocos de 1024 elementos. A conta tem duas passadas: um grupo por bloco soma o bloco, pela fonte
do algoritmo no ponto `soft_energy_source` (em paralelo mesmo num corpo grande), e um grupo por corpo soma os blocos e
grava a fatia — em ordem fixa, sem atômicos de float. Custo no M4: 0,05 ms com 65 536 partículas (um corpo ou 1024),
abaixo de 1 % do quadro de 60 Hz. Leitura na CPU: `await app.resources.read(corpo, 'energy')`. O smoke `softEnergy`
confere os três termos contra a referência f64 do estado lido (`physics/reference/energy.ts`; limites pelo
arredondamento f32 de cada termo e das duas somas), a potência e a janela contra as fatias guardadas e, no XPBD e no
FEM, contra a lei discreta do amortecimento de cada solver.

```ts
app.world.insert(new EnergyMeter());
const cloth = new SoftBody({ algorithm: 'XPBD', position, mass, edges: { a, b, compliance: 1e-4 } });
app.world.insert(cloth);
app.step(1 / 60, 60);
const { kinetic, potential, elastic, power, window } = (await app.resources.read(cloth, 'energy'))!;
```

## Campos de força e emissores (spec 009)

Todo solver (rígido, XPBD, FEM, MPM, SPH, PBF) e todo emissor somam, a cada passo, a gravidade uniforme do
`GravityField` e os **campos da cena** pelo ponto `field`: os prontos — `GravityField` com fonte pontual
(`sourceMode: 1`, atração G·M/r²), `WindField` (direção × intensidade, rajadas pela turbulência), `VortexField`
(giro em torno do eixo, decaindo com a distância), `DragField` (−(linear + quadrático·|v|)·v), `BuoyancyField`
(abaixo do nível, g·ρ_meio/ρ_corpo para cima, nos corpos com densidade: fluidos de partículas e MPM) — e as
`FieldFunction` do usuário (`fn field_fn(x, v, time, body, data) -> vec3f`). Os campos são acelerações (m/s²); o rígido
recebe o campo no centro de massa, sem torque. Sem campos na cena, as trajetórias são as de antes, bit a bit.

```ts
app.world.insert(new WindField({ direction: [1, 0, 0, 0], magnitude: 2, turbulence: 0.3 }));
app.world.insert(
    new FieldFunction({
        params: { radius: 'f32', k: 'f32' },
        values: { radius: 1, k: 6 },
        code: /* wgsl */ `
fn field_fn(p: WorldPoint, v: vec3f, time: f32, body: FieldBody, data: FieldFnParams) -> vec3f { let x = world_point_value(p);
    let d = vec3f(x.x, 0.0, x.z);
    let r = max(length(d), 1e-4);
    return -d / r * (r - data.radius) * data.k;   // atrai para um anel
}`,
    }),
);
```

`ComputeParticleEmitter` roda inteiro na GPU (`EmitterFlow`): `rate` partículas por segundo contadas por passo da
física, vida `lifetime`, anel de `maxParticles`; a criação é a forma (`PointEmitterShape`, `SphereEmitterShape`,
`ConeEmitterShape`) ou uma `EmitFunction` (`fn emit_fn(i, time, seed, data) -> EmittedParticle`, com `emit_rand`); as
partículas integram gravidade e campos e são desenhadas pela `PointCloudGeometry` da entidade (`maxPoints =
maxParticles`) com um material de pontos.

## Superfícies colidíveis (spec 010)

Uma `ParametricSurface` com `SurfaceCollider` vira colisor para todos os solvers e emissores: corpos rígidos (contato
por canto da caixa ou no centro da esfera, atrito e restituição do corpo), SPH, PBF e MPM (empurrão para fora e
adesão da 030), XPBD, FEM e emissores (que antes não colidiam com nada; agora colidem com todos os colliders). O campo
é construído na GPU a partir da mesma função que desenha a superfície, com o espaço da cena e a transformação da
entidade:

- `mode: 'height'` (padrão) — terreno: altura sobre o plano xz local (fora da área do terreno, nada colide; dobras
  ficam com a altura máxima);
- `mode: 'distance'` — superfície geral (toro, esfera, tubo): distância com sinal numa grade 3D em volta da
  superfície, dentro = lado oposto ao da normal.

```ts
const terrain = new ParametricSurface({ preset: 'terrain', resolution: [128, 128] });
app.world.insert(terrain.add(new SurfaceCollider({ mode: 'height' })).add(new StandardMaterial()).add(new Transform()));
const torus = new ParametricSurface({ preset: 'torus', params: [0.6, 0.25] });
app.world.insert(torus.add(new SurfaceCollider({ mode: 'distance', resolution: 64 })).add(new StandardMaterial()).add(new Transform()));
```

## Fluidos e corpos moles empurram os corpos rígidos (P7)

O acoplamento com os corpos rígidos é nos dois sentidos. Fluidos (SPH, PBF, MPM) e corpos moles (XPBD, FEM) são
empurrados para fora dos colliders de um `RigidBody` e devolvem ao corpo o impulso que perderam: o cubo leve boia, o
pesado afunda, a esfera pousa no corpo elástico e o afunda, o pano segura o que cai nele. Não há nada a ligar: basta o
corpo rígido e o fluido (ou o corpo mole) na mesma cena.

- Cada solver soma, por corpo, o impulso do contato (a massa da partícula vezes a velocidade com que ela se aproximava
  do corpo) e, nos fluidos, o da pressão da fronteira sólida. O `RigidReactionFlow` aplica a soma à velocidade linear e
  angular do corpo no fim da física do quadro, e o solver rígido a integra no passo seguinte.
- Quem roda em substeps vê o corpo na pose de cada substep (a do fim do quadro, de volta pela velocidade), não um salto
  de um quadro inteiro.
- O acoplamento é explícito: com mais massa de partículas tocando o corpo de um lado do que a massa dele (um corpo muito
  leve num fluido de partículas pesadas), a reação entra reduzida nesse eixo para não oscilar.
- As partículas ficam afastadas das faces do corpo (o raio delas; a meia célula da grade no MPM): um corpo de poucas
  partículas de largura desloca mais fluido do que o volume dele e boia um pouco alto. Com mais resolução a diferença
  diminui.

## Consultas espaciais e o controlador de personagem (P9)

As consultas contra os colliders da cena — todas as formas da tabela, paradas ou de corpos rígidos — são Resources que
o `SpatialQueryFlow` resolve na GPU a cada quadro de física.

```ts
// Um raio: o primeiro collider no caminho.
const ray = new RayQuery({ origin: [0, 5, 0], direction: [0, -1, 0], maxDistance: 20 });
// Uma esfera lançada (a consulta de forma): onde o centro dela para.
const cast = new RayQuery({ origin: [0, 5, 0], direction: [0, -1, 0], radius: 0.25 });
app.world.insert(ray);
app.world.insert(cast);
// A leitura é assíncrona: o acerto do último quadro simulado.
const hit = await app.resources.read(ray, 'hit');
if (hit.point[3] >= 0) console.log('a', hit.point[3], 'm, normal', hit.normal.slice(0, 3));
ray.origin = [2, 5, 0]; // a consulta acompanha
```

`hit.point` é o ponto (`xyz`, no bloco da origem) e a distância (`w`, negativa sem acerto); `hit.normal`, a normal da
superfície. As formas do caminho vêm da grade das formas, trecho a trecho, e o toque é o exato de cada forma (numa
superfície, a precisão do campo dela; numa malha com `contact: 'triangles'`, a do triângulo). `mask` diz as camadas dos
colisores que a consulta vê (padrão: todas).

O `CharacterController` é uma cápsula em pé que a aplicação dirige pela velocidade:

```ts
const hero = new CharacterController({ position: [0, 2, 0], radius: 0.3, halfHeight: 0.6, slopeLimit: 50 });
app.world.insert(hero.add(new StandardMaterial())); // a posição vai para o Transform da entidade (hero.transform)
hero.move = [1.5, 0, 0]; // m/s, a cada mudança de comando
hero.jump = 4; // enquanto > 0 e no chão
const state = await app.resources.read(hero, 'state'); // pos, vel e, em vel[3], se está no chão
```

Ele cai com a gravidade da cena (`gravityScale`), para no chão, sobe as rampas até `slopeLimit` sem escorregar, e na
parede ou na rampa íngreme demais desliza. Não é um corpo rígido: nada o empurra e ele não empurra os corpos.

## Partículas de solvers diferentes se tocam (P7)

Fluidos e corpos moles de solvers diferentes colidem entre si: o fluido enche o pano e o faz ceder, o corpo elástico
boia ou afunda no tanque, dois fluidos de solvers diferentes não ficam um dentro do outro. Também não há nada a ligar:
com partículas de dois ou mais solvers na cena, o `ParticleContactFlow` roda depois deles.

- A cada quadro o estágio junta as partículas de todos os pools (SPH, PBF, MPM fluido e mole, XPBD, FEM) numa lista
  comum, monta uma grade sobre ela e resolve os pares de pools diferentes que se sobrepõem: cada partícula sai da
  sobreposição e perde a velocidade de aproximação na proporção do inverso da massa dela. São quatro rodadas por quadro.
- O raio de contato: metade do espaçamento nas partículas de fluido; 5 cm (`SoftBody.CONTACT_RADIUS`) no corpo de
  arestas (pano, corda); no corpo de tetraedros, metade da maior aresta dos elementos de cada nó, para que as esferas
  dos nós fechem o volume e o fluido não entre no corpo.
- É contato, não mistura: dois fluidos de mesma densidade em solvers diferentes se separam em camadas pela ordem em que
  chegaram, sem empuxo de um no outro.
- Partículas do mesmo solver não entram (o próprio solver cuida delas). Com um solver só na cena, o estágio não roda.

### Malha de triângulos (`MeshCollider`)

Uma malha qualquer colide pelo mesmo caminho: o `MeshCollider` é um `SurfaceCollider` em modo distância cujo campo é
construído na GPU a partir dos triângulos (9 números por triângulo, no espaço da entidade). Corpos rígidos, fluidos,
corpos moles e emissores colidem com ele sem nada a mais.

```ts
app.world.insert(new MeshCollider({ triangles, resolution: 64 }).add(new Transform({ position: [3, 0, 0, 1] })));
// Malha aberta (um terreno de triângulos, uma parede): o lado de fora é o da frente das faces.
app.world.insert(new MeshCollider({ triangles: wall, closed: false }).add(new Transform()));
```

- `closed` (padrão `true`): a malha tem dentro e fora, e o lado de cada ponto sai da paridade das faces que um raio
  cruza — exato também em malha côncava (uma bacia, um túnel). Com `false`, o lado é o da frente da face mais próxima.
- A precisão é a do campo: detalhe menor que a célula (a caixa da malha dividida por `resolution`) some. O campo é
  construído uma vez; quando a entidade se move, só a transformação dele é refeita.
- Fora da caixa do campo a distância continua valendo (medida até o ponto da superfície mais próximo da caixa): um corpo
  maior que a folga do campo toca a superfície na hora. Vale para todo `SurfaceCollider` em modo distância.

Superfície que anima (`animated`, espaço na cena ou `TransformFunction`) tem uma cópia do campo por passo fixo do
quadro: a mesma trajetória a 30, 60 e 144 Hz. Limites: `Transform` animado por função entra com um quadro de atraso;
escala não uniforme aproxima a distância pela menor escala; até 16 superfícies colidíveis por estágio; corpos mais
rápidos que a espessura da grade não atravessam (o tempo de impacto dos corpos e a varredura das partículas). A folga (`margin`) é 0 por padrão — uma
folga maior que a dos contatos entre corpos desestabiliza pilhas.

Fluidos sobre terreno ou superfícies abertas usam o domínio aberto do material, sem paredes:
`new ParticlePhysics({ bounds: 'open', domainMin, domainMax })` — a caixa do domínio só limita o cálculo (a grade de
vizinhos); o fluido colide só com os colliders da cena, e a partícula que sai da caixa por baixo ou pelos lados é
retirada. O padrão (`'walls'`) mantém o chão e as paredes do domínio, com adesão.

**Água com parâmetros físicos (spec 010).** Em vez de `cohesion`/`adhesion` adimensionais, o material aceita a tensão
superficial e o ângulo de contato reais: `surfaceTension` (N/m) e `contactAngle` (graus, padrão 90). A coesão vira
γ/(ρ s² g), a adesão coesão·(1 + cos θ) e a parede ganha o arrasto tangencial μ/(ρ s²) da viscosidade. As duas formas são
exclusivas. `ParticlePhysics.WATER` traz a água (ρ 1000, μ 0,001 Pa·s, γ 0,072 N/m, θ 30°):

```typescript
app.world.insert(new ParticlePhysics({ ...ParticlePhysics.WATER, particleSpacing: 0.0125, bounds: 'open', domainMin, domainMax }));
```

**Partículas secundárias (spray, espuma, bolhas).** `DiffuseParticles` (Ihmsen et al. 2012) gera, onde o fluido
aprisiona ar, forma cristas e tem energia, partículas leves classificadas pela vizinhança do fluido: spray (balístico,
com arrasto do ar; o que bate num sólido se desfaz), espuma (levada pela superfície, se dissolve) e bolhas (empuxo e
arrasto para o fluido). Tudo na GPU pelo `DiffuseFlow` (fase physics), determinístico; a entidade já traz a nuvem de
pontos, o `DiffuseMaterial` e o `Transform`:

```typescript
const agua = new FluidBody({ algorithm: 'PBF', position });
app.world.insert(agua);
app.world.insert(new DiffuseParticles({ source: agua, maxParticles: 32_768 }));
```

A geração lê o fluido no fim de cada quadro: a quantidade de spray varia um pouco com a taxa de quadros; a dinâmica do
fluido continua a mesma a 30/60/144 Hz.

## A água que molha os sólidos (spec 034)

A água dos corpos de fluido deixa nos sólidos uma película mais fina que as partículas (`FluidFieldFlow`, `field_film_*.wgsl`). O que ela faz em cada sólido vem da física da superfície, um componente da entidade do collider — não do material, que é só a aparência:

```ts
world.insert(new BoxCollider({ … }).add(new SurfacePhysics(SurfacePhysics.CONCRETE)));
world.insert(new BoxCollider({ … }).add(new SurfacePhysics({ roughness: 1.2, hysteresis: 20, temperature: 35 })));
world.insert(new Atmosphere({ temperature: 28, relativeHumidity: 0.3, windSpeed: 2 }));
```

- **Rugosidade e histerese** (`roughness`, `hysteresis`, `contactAngle`): a borda da película segura parada a espessura f / (ρ g_t ℓ), com f = γ (cos θ_r* − cos θ_a*) de Furmidge e os ângulos aparentes de Wenzel (cos θ* = r cos θ). Acima disso o excesso rompe a borda e desce na velocidade da película fina de Nusselt (g_t h² / 3ν, freada por 1/r), molhando o seco à frente sobre a superfície dos sólidos e deixando atrás a espessura presa; películas que se encontram somam.
- **Porosidade** (`porosity`, `poreRadius`, `thickness`): a água livre entra nos poros por Lucas–Washburn, A² = W t com W = φ² γ r cos θ / (2μ), até φ × espessura. O raio é o efetivo, que reproduz a sortividade medida (os presets: concreto ~0,1 mm/√s, tijolo ~0,3 mm/√s).
- **Evaporação** (`Atmosphere` e `temperature` da superfície): a taxa de Carrier, (0,089 + 0,0782 V)(p_w − p_a)/Y, com as pressões de vapor de Magnus; primeiro a água livre, depois a dos poros, na taxa vezes a saturação.

Sem `SurfacePhysics`, o sólido (e as paredes do domínio) é o padrão: liso, impermeável, histerese de 10°. Quem sombreia lê a película e a saturação dos poros pelo ponto `scene_wetness` (`closure_wet`: a película dá o brilho da água; a película e os poros escurecem a base). As fórmulas estão em `physics/wetting/wetting.ts`; o smoke `wetting` as confere na GPU.

## Busca de vizinhança (SPH, PBF)

Reconstruída a cada substep: célula de cada partícula viva, soma de prefixos, espalhamento, ordenação por índice dentro
de cada célula (com as posições copiadas na mesma ordem) e busca em 9 faixas de células contíguas numa ordem fixa,
gravando a lista intercalada (`k * stride + i`). A lista é determinística (trajetórias bit a bit entre execuções e nas
taxas de 30/60/144 Hz) sem vetor local por partícula. As partículas vivas fora da grade ficam numa célula extra no fim
(na ordem, nunca vizinhas de ninguém). Com 64 000 partículas SPH, o bench `particles/64k` roda a 74 fps (13 ms de GPU
por quadro, desenho incluído).

**Ordem por célula (`byRank`, ligada no SPH e no PBF).** A busca grava também a ordem por célula (`neighborOrder`: no
posto `t`, a partícula + 1) e roda nela; a lista e a contagem ficam pelo posto (`k * stride + t`). Os kernels que leem
vizinhos rodam na mesma ordem (`neighbor_particle(t, n)`): threads vizinhos tratam partículas vizinhas no espaço e leem
os mesmos vizinhos, e o cache da GPU os reaproveita. Cada partícula faz as mesmas contas na mesma ordem de vizinhos —
o estado sai idêntico bit a bit. Medido no M4 (cena do tanque, PBF): igual com 37 mil partículas (os dados cabem no
cache), 18 → 14,4 ms por passo com 72 mil.

**Passes de computação.** Cada iteração do solver grava os seus despachos no passe da busca de vizinhos
(`rebuild(frame, n, then)`: três passes por iteração, um marcador de depuração por despacho). Abrir um passe custa mais
que um despacho de dezenas de milhares de partículas; dentro do passe, cada despacho já vê o que o anterior escreveu.

## Convenções dos Flows

- **Slots, não consultas**: cada solver declara os seus slots (`slot.bodies()`, `slot.singleton(Time.schema)`, pools
  opcionais de restrições e colliders…); a C2 os resolve e entrega ao `dispatch(frame, bound)` — contagem, buffer e
  slot de cada entidade, sempre atuais.
- **Bind groups da C2**: layouts das declarações de recursos (`wgslResource`, spec 031) e bind groups criados pela C2 (fontes pelo fornecedor de cada recurso: slots, pools, resolvers ou privados pela identidade do recurso).
  Quando um pool dobra de capacidade, a C2 recria os grupos afetados (`bindGroupReplaced`) antes da próxima gravação;
  o solver não cria nem religa buffers próprios.
- **Espaço de trabalho pela C2** (spec 039): o trabalho por partícula ou por corpo é descritor de pool do próprio corpo
  (mesmo slot do `body`, `upload: 'never'`, `allocation: 'onDemand'`); o trabalho da instância (parâmetros, pares,
  contadores, grades) é descritor do Resource de trabalho do solver (`slot.work`), criado e removido pela C2 com o Flow,
  dimensionado por `reserve` e lido por `resources.read`. Ver [Flows — Espaço de trabalho](./flows.md#espaço-de-trabalho-spec-039).
- **Parâmetros fora da gravação**: os parâmetros por passo são escritos em `framePrepare` no Resource de trabalho; o
  `dispatch` só grava.
- **Remoção**: a C2 libera os slots dos pools e entrega `slotChanged`/`poolReallocated` quando aplicável; a posse da
  GPU do slot é devolvida.
- **Uniforms por iteração**: um descritor `uniform` com `regions: { count }` no Resource de trabalho — uma região por
  passo/substep, alinhada ao adaptador, escolhida por offset dinâmico no `bindTo`.
- **Substituição**: `app.flows.override(bodyType, factory, opções)` troca o solver de um tipo de corpo.

---

> **Veja também:** os pipelines internos de cada flow em
> [Pipeline XPBD](./pipeline_xpbd.md), [Pipeline LCP](./pipeline_lcp.md),
### Formas do corpo rígido

| `shape`     | Medidas                                   | O que é                                                    |
| ----------- | ----------------------------------------- | ---------------------------------------------------------- |
| `'sphere'`  | `radius`                                  | esfera                                                     |
| `'box'`     | `halfExtents`, `radius` (opcional)        | caixa; com `radius`, de cantos redondos                    |
| `'capsule'` | `radius`, `halfHeight`                    | cilindro de eixo y fechado por duas meias esferas          |
| `'cylinder'`| `radius`, `halfHeight`, `round`           | cilindro de eixo y                                         |
| `'cone'`    | `radius`, `halfHeight`, `round`           | cone de eixo y, a base embaixo                             |
| `'convex'`  | `points`, `round`                         | casco convexo de uma nuvem de pontos                       |
| `'compound'`| `parts` (formas acima com pose)           | união de convexas: a forma côncava declarada               |
| `'mesh'`    | `triangles` (fechados), `resolution`      | malha de triângulos qualquer, côncava ou não               |

Cada forma anexa o colisor dela (`SphereCollider`, `BoxCollider`, `CapsuleCollider`, `CylinderCollider`,
`ConeCollider`, `ConvexCollider`, `CompoundCollider`, `MeshCollider`), e todos os solvers colidem com todas (fluidos,
corpos moles, emissores, consultas). `layer` e `mask` vão para o colisor (ver [Colisões](./colisoes.md)).

```ts
world.insert(new RigidBody({ shape: 'capsule', radius: 0.1, halfHeight: 0.2, mass: 1, position: [0, 1, 0] }));
world.insert(new RigidBody({ shape: 'box', halfExtents: [0.1, 0.1, 0.1], radius: 0.05, mass: 1 }));
```

Um corpo de forma livre é a composição ou a malha. Fora de uma caixa, perto de uma aresta ou de um canto, a normal do
contato aponta do ponto mais próximo da caixa (não da face).

### Molas e juntas entre corpos rígidos

`SpringConstraint` e `JointConstraint` ligam dois `RigidBody` (os dois na cena antes da restrição; um corpo de massa 0
prende ao mundo). O `LCPFlow` as resolve em cada substep, depois da gravidade e antes dos contatos.

```ts
const teto = new RigidBody({ shape: 'sphere', radius: 0.01, mass: 0, position: [0, 2, 0] });
const peso = new RigidBody({ shape: 'sphere', radius: 0.05, mass: 1, position: [0.1, 1.5, 0] });
world.insert(teto);
world.insert(peso);
// Um pêndulo: os dois corpos com o ponto [0, 2, 0] em comum.
world.insert(new JointConstraint({ a: teto, b: peso, kind: 'ball', anchor: [0, 2, 0] }));
// Uma mola de 200 N/m entre os centros, com o comprimento de repouso da distância inicial.
world.insert(new SpringConstraint({ a: teto, b: peso, stiffness: 200, damping: 2 }));
```

| `kind`     | O que mantém                                                  |
| ---------- | ------------------------------------------------------------- |
| `'ball'`   | um ponto em comum (giram livres em volta dele)                |
| `'hinge'`  | o ponto e um eixo (`axis`): giram só em volta dele            |
| `'fixed'`  | o ponto e a rotação relativa (soldados)                       |
| `'slider'` | o segundo corpo só anda ao longo do eixo (`axis`), sem girar  |

O ponto (`anchor`) e o eixo são dados no mundo, na pose inicial dos corpos. A dobradiça e a deslizante aceitam
`limits: [mínimo, máximo]` (rad em volta do eixo, ou m ao longo dele, contados da pose inicial) e
`motor: { speed, maxForce }` (a velocidade alvo e o torque ou a força máxima com que o motor a busca):

```ts
// Uma porta que abre até 90° e um motor que a fecha devagar.
world.insert(
    new JointConstraint({
        a: batente,
        b: porta,
        kind: 'hinge',
        anchor: [0, 1, 0],
        axis: [0, 1, 0],
        limits: [0, Math.PI / 2],
        motor: { speed: -0.5, maxForce: 2 },
    }),
);
```

A mola aplica F = −k·(|d| − repouso) − c·v nos pontos de fixação (`anchorA`, `anchorB`, no espaço de cada corpo; o
padrão é o centro). As restrições são resolvidas uma a uma (até 16 384 por tipo); a mola é explícita — estável com
k·dt² bem abaixo da massa, com dt o do substep.

### Corpo elástico por elementos finitos

Um `SoftBody` do FEM com `tetrahedra` (4 índices locais de partícula por tetraedro) volta à forma de repouso — a das
posições iniciais. O material é isotrópico, pelo módulo de Young e pelo coeficiente de Poisson:

```ts
world.insert(
    new SoftBody({
        algorithm: 'FEM',
        position, // x, y, z por nó
        mass: 0.5, // kg por nó
        tetrahedra, // 4 nós por tetraedro
        elastic: { youngModulus: 50_000, poissonRatio: 0.3 },
    }),
);
```

O solve é o Neo-Hookeano estável por restrições (Macklin e Müller 2021) em passos pequenos: uma passada por substep,
os tetraedros de cada corpo resolvidos por cor num grupo de trabalho da GPU. Com tetraedros na cena o `FEMFlow` usa
`elasticSubsteps` (padrão 10) substeps por passo; mais substeps deixam o corpo mais perto da rigidez pedida. Sem
`tetrahedra`, os nós só caem e colidem. Até 63 cores por corpo (um nó com tetraedros demais em volta é erro na criação); o
material é por corpo.

> [Pipeline FEM](./pipeline_fem.md) e [Pipeline MPM](./pipeline_mpm.md);
> a comparação de abordagens de soft body em [SoftBody](./SoftBody.md).
