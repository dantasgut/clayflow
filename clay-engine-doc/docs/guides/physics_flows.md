---
sidebar_position: 10
title: Physics Flows
---

# Physics Flows

A Clay Engine roda **toda a física na GPU** via compute shaders. Não há fallback CPU. Cada categoria de simulação é um `Flow` registrado por factory com o `bodyType` do seu pool; a Camada 2 o instancia quando o primeiro body do tipo entra na cena (ver [Flows](./flows.md)).

## Criando bodies — vocabulário de domínio (recomendado)

O autor cria o corpo pelo **tipo** (spec 045): `RigidBody`, `ArticulatedBody`, `Cloth`, `Rod`, `SoftBody`,
`GranularBody` e `FluidBody`. Ele diz o que o corpo é e de que material é feito; o motor escolhe o solver, deriva o
layout do registro da GPU (`pos.w`, `mat_props`, `body_shape`, `I_inv`), anexa o colisor coerente, e o **Flow do
solver entra em cena sozinho** ao inserir o corpo. Mesmo padrão de `StandardMaterial`/`BoxGeometry`. A tabela dos
tipos, dos solvers e das propriedades está em [Tipos de corpos, solvers e material](#tipos-de-corpos-solvers-e-material-spec-045).

```typescript
import { Cloth, FluidBody, GranularBody, MechanicalMaterial, RigidBody, Rod, SoftBody } from 'webgpu-engine';

const borracha = new MechanicalMaterial(MechanicalMaterial.RUBBER);
const areia = new MechanicalMaterial(MechanicalMaterial.SAND);
app.world.insert(borracha); // o material entra na cena antes dos corpos que o usam
app.world.insert(areia);

// Corpo rígido (LCP): a massa pela densidade e o volume da forma; colisor e Transform anexados
const bola = new RigidBody({ shape: 'sphere', radius: 0.4, material: borracha, position: [0, 2, 0] });
// Tecido (XPBD): a malha, a espessura e o material; dois cantos presos
const pano = new Cloth({ position: vertices, triangles, thickness: 0.001, material: borracha, pinned: [0, 31] });
// Haste (XPBD, haste de Cosserat): a linha de pontos e o raio
const cabo = new Rod({ position: pontos, radius: 0.005, material: borracha, pinned: [0, 1] });
// Volume elástico: com tetraedros, FEM; `solver: 'XPBD'` troca o solver
const gelatina = new SoftBody({ position: nos, tetrahedra, material: borracha });
// Areia (MPM): o volume preenchido no espaçamento do domínio
const monte = new GranularBody({ fill: { shape: { box: { center: [0, 0.2, 0], halfExtents: [0.1, 0.2, 0.1] } } }, material: areia });
// Líquido: PBF por padrão; `solver: 'SPH'` ou `'MPM'` troca
const agua = new FluidBody({ fill: { shape: { sphere: { center: [0, 1, 0], radius: 0.2 } } } });
```

As opções de antes continuam valendo: `algorithm` é sinônimo de `solver` (os dois juntos têm de ser iguais), e a
massa, o atrito e a restituição dados à mão no corpo rígido valem sem material.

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

**Coesão, adesão e viscosidade (spec 030).** Desde a spec 045 a viscosidade, a tensão superficial e o ângulo de
contato são do material de cada corpo (`MechanicalMaterial`), e dois líquidos diferentes convivem no mesmo solver. Os
campos abaixo, no `ParticlePhysics` (um por cena), valem para o material padrão da cena — o dos corpos que não
declaram material —, e as cenas de antes não mudam de valor:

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

## Tipos de corpos, solvers e material (spec 045)

### Os tipos e o solver de cada um

| Tipo              | O que é                                                                     | Solver padrão                                                                 | Outros       |
| ----------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------ |
| `RigidBody`       | corpo rígido: toda forma da colisão (046), composta ou não                  | LCP                                                                           | —            |
| `ArticulatedBody` | elos rígidos e juntas declarados como um corpo (braço, boneco, corrente)     | LCP                                                                           | —            |
| `Cloth`           | tecido e casca: malha de triângulos com espessura                           | XPBD (arestas e flexão)                                                       | —            |
| `Rod`             | haste e corda: linha de pontos com raio                                     | XPBD (haste de Cosserat, solver direto)                                       | —            |
| `SoftBody`        | volume deformável                                                           | pelo que o corpo declara: tetraedros, FEM; arestas, dobradiças ou haste, XPBD; só pontos, MPM | XPBD, MPM    |
| `GranularBody`    | areia e neve                                                                | MPM sólido, com a lei do material                                             | —            |
| `FluidBody`       | líquido                                                                     | PBF (`DEFAULT_FLUID_SOLVER`)                                                  | SPH, MPM     |

- O `SoftBody` com tetraedros e `solver: 'XPBD'` vira arestas e volumes por tetraedro; no MPM o volume é dado em
  pontos (tetraedros no MPM são erro). O gás é da spec 047.
- O PBF ficou o padrão do líquido pela medida da T066: o PBF e o SPH passam nos mesmos casos de referência, nenhum com
  erro menor de forma clara, e no empate fica o PBF.
- `GranularBody` sem ângulo de atrito nem limites da neve no material é um sólido elástico do MPM.
- O caminho cru (`{ schema, data }`) continua, para todo tipo de partícula e para o rígido.

### O material mecânico

`MechanicalMaterial` é um Resource em pool: as propriedades em unidades físicas (SI; ângulos em graus), conferidas na
criação — valor fora do domínio físico (Poisson ≥ 0,5, densidade ≤ 0, atrito negativo…) é erro. O corpo aponta para um
material (`material` nas opções); um material serve a quantos corpos se queira, de qualquer solver. O material tem de
estar na cena antes do corpo. Dois corpos de materiais diferentes convivem no mesmo solver: cada partícula leva o
registro do corpo dela (`block.w`), e os programas leem o material por ele.

| Propriedade                                         | Unidade | Padrão                      |
| --------------------------------------------------- | ------- | --------------------------- |
| `density`                                           | kg/m³   | 1000                        |
| `youngModulus`                                      | Pa      | 5e4                         |
| `poissonRatio`                                      | —       | 0,3                         |
| `friction` (ou `staticFriction`, `dynamicFriction`) | —       | 0,5                         |
| `restitution`                                       | —       | 0,2                         |
| `rollingResistance`                                 | m       | 0                           |
| `linearDamping`, `angularDamping`                   | 1/s     | 0,05                        |
| `viscosity`                                         | Pa·s    | 0,01                        |
| `surfaceTension`                                    | N/m     | 0 (desligada)               |
| `contactAngle`                                      | graus   | 90                          |
| `yieldStress`, `hardening`                          | Pa      | não escoa; 0                |
| `fractureStress`                                    | Pa      | não rompe                   |
| `frictionAngle`, `cohesion`                         | graus, Pa | 0; 0                      |
| `criticalCompression`, `criticalStretch`, `hardeningExponent` | — | sem neve; ξ = 10       |
| `frictionCombine`, `restitutionCombine`             | regra   | `'geometric'`, `'max'`      |

**O material padrão** (`MechanicalMaterial.defaults`): a densidade da água, E = 50 kPa, ν = 0,3, atrito 0,5,
restituição 0,2, amortecimento de 0,05/s, viscosidade 0,01 Pa·s, sem tensão superficial, sem escoamento nem ruptura. Na
cena, ele é um Resource (`defaultMaterialByEvent`), no slot 0 do pool dos materiais; as propriedades de material do
`ParticlePhysics` (densidade, viscosidade, restituição, Young, Poisson, coesão e adesão) valem para ele, por
compatibilidade. `MechanicalMaterial.of(world)` devolve o da cena.

**Os prontos** (opções para `new MechanicalMaterial(...)`):

| Pronto     | Valores                                                                                                  |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| `WATER`    | 998 kg/m³, 1,0 mPa·s, 0,072 N/m, restituição 0                                                           |
| `OIL`      | 920 kg/m³, 60 mPa·s, 0,032 N/m, restituição 0                                                            |
| `RUBBER`   | 1100 kg/m³, E = 5 MPa, ν = 0,48, atrito 0,9, restituição 0,8                                             |
| `STEEL`    | 7850 kg/m³, E = 200 GPa, ν = 0,3, atrito 0,6, restituição 0,6, escoamento a 250 MPa                      |
| `WOOD`     | 500 kg/m³, E = 10 GPa, ν = 0,35, atrito 0,5, restituição 0,4                                             |
| `SAND`     | 2200 kg/m³, E = 354 kPa, ν = 0,3, atrito 0,6, ângulo de atrito interno de 35°, sem coesão (Klár et al. 2016) |
| `SNOW`     | 400 kg/m³, E = 140 kPa, ν = 0,2, atrito 0,3, θc = 2,5 %, θs = 0,75 %, ξ = 10 (Stomakhin et al. 2013)     |

A rigidez da areia é a do grão solto da simulação: a da areia compactada (dezenas de MPa) pede passos cem vezes
menores.

**No contato**, o atrito e a restituição do par saem dos dois materiais pela regra de combinação (`material_combine`):
a média geométrica no atrito e o maior na restituição, por padrão; com regras diferentes nos dois lados, vale a de maior
código. Vale no solver rígido e no contato das partículas com os sólidos.

### Quem lê o quê

A tabela de suporte (`src/elements/physics/material/support.ts`, conferida contra o código dos solvers). Conta só o
que o autor declarou no material; `friction` conta como o atrito dinâmico. O que **não se aplica** ao tipo é ignorado
sem erro; o que **se aplica** e o solver do corpo não lê é **erro na criação**, com o nome da propriedade e os solvers
que a leem.

| Propriedade                  | Rígido (LCP) | XPBD | FEM  | MPM sólido | SPH  | PBF  | MPM fluido |
| ---------------------------- | ------------ | ---- | ---- | ---------- | ---- | ---- | ---------- |
| densidade                    | lê           | lê   | lê   | lê         | lê   | lê   | lê         |
| módulo de Young              | —            | lê   | lê   | lê         | —    | —    | —          |
| Poisson                      | —            | lê   | lê   | lê         | —    | —    | —          |
| atrito estático              | lê           | lê   | lê   | erro       | erro | erro | erro       |
| atrito dinâmico (`friction`) | lê           | lê   | lê   | lê         | erro | erro | lê         |
| restituição                  | lê           | lê   | lê   | erro       | lê   | lê   | erro       |
| resistência ao rolamento     | lê           | —    | —    | —          | —    | —    | —          |
| amortecimento linear         | lê           | lê   | lê   | erro       | erro | erro | erro       |
| amortecimento angular        | lê           | —    | —    | —          | —    | —    | —          |
| viscosidade                  | —            | —    | —    | —          | lê   | lê   | lê         |
| tensão superficial, ângulo   | —            | —    | —    | —          | lê   | lê   | erro       |
| escoamento, endurecimento    | —            | erro | lê   | lê         | —    | —    | —          |
| ruptura                      | erro         | lê   | lê   | erro       | —    | —    | —          |
| ângulo de atrito, coesão     | —            | —    | —    | lê         | —    | —    | —          |
| limites da neve (θc, θs, ξ)  | —            | —    | —    | lê         | —    | —    | —          |

"—": não se aplica ao tipo. O rígido é o ideal infinitamente rígido; o corpo de partículas não gira; o líquido não tem
módulo de cisalhamento, escoamento nem ruptura; a viscosidade, a tensão superficial e o ângulo de contato são só de
líquido; o ângulo de atrito interno, a coesão e os limites da neve, só de granular.

- **MPM sólido**: a lei vem do material, uma por material — a neve pelos limites críticos, von Mises pelo escoamento,
  Drucker-Prager pelo ângulo de atrito; sem nenhum, Neo-Hookean elástico. Ver [Pipeline MPM](./pipeline_mpm.md).
- **FEM**: von Mises por elemento, com o escoamento e o endurecimento; a ruptura do elemento.
- **XPBD**: a ruptura das ligações (aresta, segmento da haste; a dobradiça e o volume caem com um par de nós deles).
- **Rígido**: a ruptura é da junta (`breakForce`, `breakTorque` na `JointConstraint`), não do material.

### As fases comuns

Cada solver é um estágio próprio; o que é igual entre eles é um programa só, ligado por slot. O inventário de
fechamento está em `specs/045-tipos-de-corpos/inventario.md`.

| Fase                                   | Onde                                                                 | Quem usa                       |
| -------------------------------------- | -------------------------------------------------------------------- | ------------------------------ |
| mudança para a âncora (spec 044)       | `particle_rebase.wgsl`, `ParticleRebase`                             | SPH, PBF, MPM, XPBD, FEM       |
| predição, colisão, velocidade          | `position_predict`, `position_collide`, `position_velocity` (`shaders/positionStep.ts`, `PositionStep`) | XPBD, FEM |
| autocontato                            | `soft_self_contact.wgsl`, `SoftSelfContact`                          | XPBD, FEM                      |
| coloração das restrições na GPU        | `constraint_color.wgsl`, `ConstraintColoring`                        | XPBD (arestas, dobradiças, volumes), FEM (tetraedros) |
| ruptura das ligações                   | `bond_break.wgsl`                                                    | XPBD, FEM                      |
| pedaços (componente conexo)            | `body_pieces.wgsl` com `component_label.wgsl`, `BodyPieces`          | XPBD, FEM; a rotulagem também nas ilhas do LCP |
| retorno ao escoamento (von Mises)      | `mpm_plastic_return` (`mpm_material.wgsl`)                           | MPM, FEM                       |
| o material do corpo                    | `body_material.wgsl`, `body_record.wgsl`, `MaterialTable`            | todos os de partículas         |
| combinação no contato                  | `material_combine.wgsl`                                              | LCP, contato com sólidos       |
| sono                                   | `BodySleepFlow` (`body_sleep*.wgsl`), a porta `body_sleeping`        | todos, fora os fluidos         |
| energia                                | `SoftEnergyFlow` (uma fonte por solver), `EnergyFlow` (rígido)       | todos                          |
| limite de passos por quadro            | `Time.stepLimit`                                                     | todos                          |

O amortecimento é um só, do material, por segundo, em todo solver. Os solvers de partículas avançam juntos, subpasso a
subpasso, com o contato entre eles no começo de cada rodada.

### O ciclo de vida

Todo tipo tem as mesmas operações:

- **Criar**: `world.insert(corpo)`; o Flow do solver entra na cena com o primeiro corpo do tipo. O material, antes.
- **Ler o estado**: `app.resources.read(corpo, 'body')` (o dado por campo; nos corpos que partem, o registro de cada
  partícula, e `SoftBody.piecesOf` o pedaço) e `app.resources.read(corpo, 'energy')` (a série).
- **Dormir e acordar**: o corpo parado — abaixo de 5 cm/s (e de 0,25 rad/s no rígido) — por 0,5 s dorme e deixa de
  rodar as fases do solver. Acorda pela força (um campo que entra, sai ou muda), pela edição do material, pelo contato
  (um sólido que se move o toca, no XPBD e no FEM; a grade em volta se move, no MPM) e pelo autor: `wake()` e
  `sleep()`. O grão que ainda cede mantém o monte acordado. O rígido é decidido pela ilha do solver a cada passo; o
  conjunto articulado dorme e acorda inteiro. O fluido não dorme (C29).
- **Cinemático**: `motion: 'kinematic'` e `moveTo(posição, rotação)`, a pose em que o corpo chega no fim do quadro; o
  solver tira dela a velocidade do passo, e o corpo empurra os outros sem ser empurrado. Vale no rígido, no XPBD e no
  FEM; no fluido e no MPM é erro na criação.
- **Estático**: `motion: 'static'`: não se move e não entra nas fases que movem; os outros o sentem. Massa zero continua
  valendo como fixo.
- **Partir**: o corpo de material com `fractureStress` reserva `maxPieces` registros (padrão 8); os pedaços colidem
  entre si e dormem cada um por si; passar do teto avisa uma vez.
- **Remover**: `world.remove(corpo)` libera o registro e a faixa de partículas; os outros corpos não saltam, e o corpo
  novo reaproveita o registro.

### Limiares publicados

Medidos no piso do projeto (Apple M4), pelos smokes do caminho de autoria. Tempo como fração do quadro de 60 Hz.

| Tipo, caso                                       | Referência                                            | Limiar                    | Medido                          |
| ------------------------------------------------ | ----------------------------------------------------- | ------------------------- | ------------------------------- |
| pêndulo (XPBD), 10 s                             | período exato                                         | 0,1 %                     | 0,008 %                         |
| quique, esfera rígida e partícula                | e²·h com o amortecimento do material (`bounce.ts`)    | ±5 %                      | borracha 61,1 e 62,9 cm contra 62,3 |
| quique, cubo mole (XPBD)                         | idem                                                  | ±10 %                     | borracha 62,8 cm; aço 24,5 contra 24,4 |
| pilha de 10 caixas, 60 s (SC-003)                | energia que não sobe                                  | 0,1 %                     | 0,0154 %; a de baixo entra 0,17 mm |
| haste engastada (`Rod`)                          | viga em balanço de Euler–Bernoulli, L − l/2           | 5 %                       | 0,960                           |
| quadro em L (`Rod`, com torção)                  | referência com a torção do braço                      | 10 %                      | 0,960; a torção 55 % da flecha  |
| energia elástica da haste                        | w² L⁵/(40 E I)                                        | 10 %                      | 0,925                           |
| chapa de plástico (`Cloth`)                      | viga com a rigidez de placa                           | publicada, até 12× (C26)  | 9,05×                           |
| algodão preso pelos cantos                       | não estica além do limite                             | 6 %                       | 4,1 a 5,1 %                     |
| cubo elástico, mesmo material                    | o FEM                                                 | 5 cm do centro do FEM     | FEM 14,8, XPBD 14,9, MPM 17,2 cm |
| monte de areia (`GranularBody`)                  | talude de Coulomb (`reference/reposeAngle.ts`)        | ±4°                       | 21,6°, 31,3°, 37,3° para φ de 20°, 30°, 40° |
| neve solta                                       | gêmeo elástico                                        | ≥ 3 % mais baixa, ln Jp < 0 | ln Jp −0,08; 1,1 cm mais baixa |
| bloco de von Mises solto (MPM, FEM)              | gêmeo elástico                                        | ≥ 5 % mais baixo, parado  | MPM 12,9 contra 15,0 cm; FEM 14,0 contra 15,5 cm |
| passo do MPM com plasticidade, 10 s              | energia com a dissipada                               | não sobe além de 2 % da queda | 0,03 %; a neve endureceu 7,1× (teto 20×) |
| barra que rompe (XPBD, FEM, haste)               | energia com a dissipada                               | 1 % da inicial; 2 a 8 pedaços | parte perto do topo           |
| junta que quebra (rígido)                        | a forte segura, a fraca quebra                        | 5 cm                      | —                               |
| boneco articulado                                | juntas fechadas, energia que não sobe                 | 3 cm; 1 %                 | 1,8 cm                          |
| cena a 10⁶ m                                     | a mesma cena na origem                                | 1 mm                      | 0,000 mm                        |
| custo: flexão, volumes (1296 tetraedros), haste de 64 pontos | fração do quadro                          | publicado                 | abaixo do ruído; 1,8 %; 0,3 %   |
| custo: refazer os pedaços                        | fração do quadro                                      | não passa do quadro       | barra 0,3 %; placa em 64 pedaços 8,9 % no pior quadro |
| custo: sono                                      | o mesmo solver acordado                               | —                             | XPBD 55 a 80 % menos dormindo |

## Mapa Body → Schema → Flow

| Body class   | Schema (pool key)    | Flow registrado | Algoritmo                        |
|--------------|----------------------|-----------------|----------------------------------|
| `RigidBody`  | `LCPSchema`          | `LCPFlow`       | LCP por cores, subpassos, ilhas  |
| `ArticulatedBody` | (os elos: `LCPSchema`; as juntas: `JointConstraint`) | `LCPFlow` | elos rígidos e juntas como um corpo |
| `Cloth`      | `XPBDSoftSchema`     | `XPBDFlow`      | XPBD: arestas e flexão           |
| `Rod`        | `XPBDSoftSchema`     | `XPBDFlow`      | XPBD: haste de Cosserat, solver direto |
| `SoftBody`   | `XPBDSoftSchema`     | `XPBDFlow`      | Position-Based Dynamics (XPBD): arestas, dobradiças, volumes, haste |
| `SoftBody`   | `FEMSchema`          | `FEMFlow`       | FEM tetraedral Neo-Hookeano, von Mises, ruptura |
| `SoftBody`   | `MPMSoftSchema`      | `MPMFlow`       | Material Point Method (sólido: elástico, von Mises, neve, Drucker-Prager) |
| `GranularBody` | `MPMSoftSchema`    | `MPMFlow`       | MPM sólido com a lei do material (areia, neve) |
| `FluidBody`  | `SPHSchema`          | `SPHFlow`       | WCSPH                            |
| `FluidBody`  | `PBFSchema`          | `PBFFlow`       | Position-Based Fluids            |
| `FluidBody`  | `MPMFluidSchema`     | `MPMFlow`       | Material Point Method (fluido fracamente compressível) |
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
    solver: 'XPBD',
    position: Array.from({ length: N }, (_, i) => [0, 2 - i * REST, 0]).flat(),
    mass: Array.from({ length: N }, (_, i) => (i === 0 ? 0 : 1)),
    edges: { a: links, b: links.map((i) => i + 1), restLength: links.map(() => REST), compliance: 0 },
});
app.world.insert(rope);
// Restrição entre corpos (mesmo pool): partículas por { body, index } — a C2 resolve o slot.
const other = new SoftBody({ solver: 'XPBD', position: [0.3, 2, 0], mass: 1 });
app.world.insert(other);
app.world.insert(new DistanceConstraint({ a: { body: rope, index: N - 1 }, b: { body: other, index: 0 }, restLength: 0.3 }));
app.start();
```

## Receita: neve com MPM

```typescript
import {
    Application, GranularBody, GravityField, MechanicalMaterial, ParticlePhysics, PointSpriteMaterial,
} from 'webgpu-engine';

const app = await Application.create({ canvas });
app.world.insert(new GravityField({ acceleration: [0, -9.81, 0, 0] }));

// A grade do MPM vem da física das partículas (slot opcional do MPMFlow): domínio e
// espaçamento definem origem, células por eixo e aresta da célula (2 × espaçamento).
const physics = new ParticlePhysics({
    particleSpacing: 0.02,
    domainMin: [-1, 0, -1],
    domainMax: [1, 1, 1],
});
app.world.insert(physics);

// A neve de Stomakhin et al. 2013 (θc, θs, ξ): o material escolhe a lei do MPM.
const neve = new MechanicalMaterial(MechanicalMaterial.SNOW);
app.world.insert(neve);
const bloco = new GranularBody({
    fill: { shape: { box: { center: [0, 0.3, 0], halfExtents: [0.1, 0.1, 0.1] } }, physics },
    material: neve,
});
app.world.insert(bloco.add(new PointSpriteMaterial({ radius: 0.01 })));
app.start();
```

O passo do MPM sai do domínio e de cada material presente (a onda elástica mais rápida manda; a neve conta com o teto
do endurecimento). Ver [Pipeline MPM](./pipeline_mpm.md).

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
| `elastic`   | 0 (o rígido não guarda energia elástica)                                               |
| `power`     | (E do passo anterior − E)/dt: a potência dissipada no passo (W)                         |
| `window`    | E de 7 passos atrás − E: a energia dissipada na janela (J)                              |
| `clamped`, `dissipated` | 0 no rígido                                                                |

Os campos são os mesmos de todo corpo (spec 045): a mesma leitura serve ao rígido e aos corpos de partículas.
`power` e `window` valem 0 enquanto a série não tem a fatia de que precisam. O anel gira só nos quadros com passo de
física: a série segue o tempo simulado. Leitura na CPU: `await app.resources.read(corpo, 'energy')` (a fatia mais
recente). Sem o medidor, nada é alocado nem calculado. A referência f64 está em `physics/reference/energy.ts`; o smoke
`energy` confere a conta contra ela (48u) e a potência e a janela contra a solução analítica do amortecimento do
material (v ← v·e^(−k·dt) por passo). A energia de um `ArticulatedBody` é a soma das séries dos elos
(`ArticulatedBody.energyOf`).

```ts
app.world.insert(new EnergyMeter());
const ball = new RigidBody({ shape: 'sphere', radius: 0.5, mass: 2, position: [0, 4, 0] });
app.world.insert(ball);
app.step(1 / 60, 60);
const { kinetic, potential, power, window } = (await app.resources.read(ball, 'energy'))!;
```

## Energia dos corpos de partículas (spec 037, spec 045)

O mesmo `EnergyMeter` liga a série dos corpos de partículas — corpos moles, granulares e fluidos: o `SoftEnergyFlow`
(fase `physics`, depois de todos os solvers) grava a cada passo de física a energia de cada corpo no canal
`SoftBodyEnergy` (8 fatias, um registro por corpo), com uma fonte por solver:

| Campo        | O quê                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| `kinetic`    | Σ ½·m·\|v\|² das partículas (partícula fixa, de massa 0, fica fora)                                         |
| `potential`  | Σ −m·g·x no campo uniforme do `GravityField` (os demais campos de força não entram)                          |
| `elastic`    | a elástica pelo modelo do solver (abaixo) ou, nos fluidos, a de pressão                                    |
| `power`      | (E do passo anterior − E)/dt, E = cinética + potencial + elástica (W)                                      |
| `window`     | E de 7 passos atrás − E (J)                                                                                |
| `clamped`    | as partículas grampeadas no limite de velocidade do corpo no passo (`maxSpeed`, padrão 30 m/s)             |
| `dissipated` | a energia que a plasticidade e a ruptura dissiparam desde a criação (J)                                    |

A soma da cinética, da potencial e da elástica com a dissipada só cai, pela dissipação numérica e pelo contato.

- **XPBD**: Σ ½·C²/α das arestas com α > 0 (C = |pⱼ − pᵢ| − repouso), mais a flexão das dobradiças, o volume dos
  tetraedros e a haste (estiramento, flexão e torção). Ligação com α = 0 é restrição rígida, sem energia definida: não
  entra. Restrições entre corpos (`DistanceConstraint` à parte) não entram na energia de nenhum corpo. A ligação que
  rompe leva para `dissipated` a energia que tinha no limite.
- **FEM**: Σ V·(μ/2·(tr FᵀF − 3) + λ/2·((det F − 1 − μ/λ)² − (μ/λ)²)) dos tetraedros do corpo, o Neo-Hookeano estável
  que o solve minimiza (zero no repouso); sem `tetrahedra`, 0. A dissipada soma o escoamento de cada elemento e a
  energia do elemento que caiu.
- **MPM sólido**: Σ V₀·ψ(F) pela lei do material do corpo, o mesmo modelo do P2G — Neo-Hookean na elástica, Hencky em
  von Mises e Drucker-Prager, o corotacional endurecido na neve —, com a massa e μ, λ do material de cada corpo. A
  dissipada é a do retorno ao escoamento.
- **Fluidos**: a energia de Tait no SPH (pela densidade da partícula); zero no PBF (a incompressibilidade é restrição,
  sem equação de estado); V₀·K/2·(J − 1)² no fluido do MPM.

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
const cloth = new SoftBody({ solver: 'XPBD', position, mass, edges: { a, b, compliance: 1e-4 } });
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
const agua = new FluidBody({ solver: 'PBF', position });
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

## Corpos rígidos: formas, molas e juntas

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
padrão é o centro). As molas são resolvidas uma por invocação e as juntas cor a cor (duas juntas da mesma cor nunca
tocam o mesmo corpo; as sem cor, em sequência), até 16 384 por tipo; a mola é explícita — estável com k·dt² bem
abaixo da massa, com dt o do substep.

**Juntas que quebram (spec 045).** `breakForce` (N) e `breakTorque` (N·m) na junta: os impulsos de cada subpasso são
somados, e a junta que passa do limite quebra — sai do solve e das ilhas, e os dois corpos voltam a colidir. É assim que
se monta um rígido que parte: a composição pré-partida, com os pedaços soldados por juntas fixas que quebram.

**Corpo articulado.** `ArticulatedBody` declara os elos e as juntas como um corpo; ao entrar na cena, insere os elos
(cada um na sua entidade) e depois as juntas, e ao sair os tira na ordem inversa. O conjunto dorme e acorda inteiro
(um elo tocado acorda todos), `wake()`/`sleep()` valem para o conjunto e `ArticulatedBody.energyOf` soma as séries dos
elos:

```ts
const tronco = new RigidBody({ shape: 'box', halfExtents: [0.1, 0.25, 0.05], material: madeira, position: [0, 1, 0] });
const braco = new RigidBody({ shape: 'capsule', radius: 0.03, halfHeight: 0.12, material: madeira, position: [0.15, 1.1, 0] });
world.insert(
    new ArticulatedBody({
        links: [tronco, braco],
        joints: [{ a: 0, b: 1, kind: 'ball', anchor: [0.12, 1.2, 0], breakForce: 500 }],
    }),
);
```

### Corpo elástico por elementos finitos

Um `SoftBody` do FEM com `tetrahedra` (4 índices locais de partícula por tetraedro) volta à forma de repouso — a das
posições iniciais. O material é isotrópico, pelo módulo de Young e pelo coeficiente de Poisson:

```ts
const espuma = new MechanicalMaterial({ density: 60, youngModulus: 50_000, poissonRatio: 0.3, yieldStress: 2e3 });
world.insert(espuma);
world.insert(
    new SoftBody({
        position, // x, y, z por nó
        tetrahedra, // 4 nós por tetraedro: o FEM é o padrão
        material: espuma, // a massa de cada nó pela densidade e pelo volume dos tetraedros em volta
    }),
);
```

O solve é o Neo-Hookeano estável por restrições (Macklin e Müller 2021) em passos pequenos: uma passada por substep,
os tetraedros de cada corpo resolvidos por cor num grupo de trabalho da GPU. Com tetraedros na cena o `FEMFlow` usa
`elasticSubsteps` (padrão 10) substeps por passo; mais substeps deixam o corpo mais perto da rigidez pedida. Sem
`tetrahedra`, os nós só caem e colidem. As cores saem da coloração na GPU quando o corpo entra (até 63 por corpo). No
fim de cada passo, o elemento escoa (von Mises, com `yieldStress` e `hardening`) e cai quando estica além da ruptura
(`fractureStress`). A opção `elastic: { youngModulus, poissonRatio }` de antes continua valendo; o que ela não der vem
do material.

---

> **Veja também:** os pipelines internos de cada solver em [Pipeline XPBD](./pipeline_xpbd.md),
> [Pipeline FEM](./pipeline_fem.md), [Pipeline MPM](./pipeline_mpm.md) e [Pipeline LCP](./pipeline_lcp.md); a
> comparação de abordagens de corpo mole em [SoftBody](./SoftBody.md); os métodos de partículas em
> [Métodos de simulação de partículas](./metodos_simulacao_particulas.md).
