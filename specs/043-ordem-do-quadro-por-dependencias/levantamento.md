# Levantamento: como a ordem do quadro é decidida hoje

Por leitura do código em 2026-12-05, no `develop` em `4fe7ec56`. Nada foi rodado. Os caminhos são relativos à raiz do
repositório.

## 1. A ordem de gravação

Fase fixa → prioridade decrescente → ordem de registro. Nenhuma declaração de leitura ou escrita entra.

- `src/scene/flows/Phase.ts:6-16`: `Phase` e `PHASE_ORDER` (physics, transform, shadow, forward, post, ui), exportado
  como API pública.
- `src/scene/flows/FlowRegistry.ts:26-39`: `RegisterOptions { type; phase; bodyType?; priority? }`; a prioridade vale 0
  por padrão. `:161-169`: `flowsInPhase` ordena por `b.priority - a.priority || a.order - b.order`. `:229-234`: o
  vencedor de um `bodyType` é o override, depois a maior prioridade, depois o último registrado.
- `src/scene/systems/ExecutionSystem.ts:61-87`: grava fase a fase os Flows prontos, cada um dentro de um
  `frame.marker`.

## 2. A segunda ordem: a do `framePrepare`

- `src/scene/systems/ResourceSystem.ts:462-471`: no `frameRecording`, gira os canais temporais e chama
  `binder.prepareFrame()`.
- `src/scene/systems/flowBinding/FlowBinder.ts:154-158`: entrega o `framePrepare` na ordem de inserção do `Map` dos
  runtimes (`:129-133`), isto é, a de instanciação. Não segue fase nem prioridade.

## 3. Os Flows registrados

Todos em `src/presentation/flows/defaults.ts:480-808`; os solvers em
`src/elements/physics/flows/defaultFlows.ts:30-69`. Na ordem efetiva do quadro:

| Fase      | Prioridade  | Flows                                                                                                                                                                                                                                                                                    |
| --------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| physics   | 1000 → −100 | motionHistory (1000), SurfaceCollider (20), LCP (10), XPBD (5), energy (0), FEM / MPM ×2 / SPH / PBF (0), softEnergy (−10), diffuse (−50), emitters (−100)                                                                                                                               |
| transform | 10 → −60    | pbrTables (10), transform (0), camera (−10), shadowMatrix (−20), softSurface (−30), parametricSurface (−40), setGraph (−50), fluidField (−50), sky (−55), cloudNoise (−56), rayScene (−60)                                                                                               |
| shadow    | 10 → −40    | lightState (10), shadow (0), cloudLight (−1), skyAmbient (−2), environment (−2), globalIllumination (−5), caustics (−10), froxels (−30), skyAerial (−31), virtualTextures (−40)                                                                                                          |
| forward   | 0 → −100    | forward (0), particles (−50), shadowRequest (−55), areaShadow (−56), refractionVolumeRequest (−61), refraction (−65), refractionDenoise (−66), refractionComposite (−67), refractionMotion (−68), clouds (−69), skyComposite (−70), skyOverflow (−70,5), skyReactive (−71), debug (−100) |
| post      | 0 → −10     | post (0), froxelReach (−10)                                                                                                                                                                                                                                                              |
| ui        | 0           | ui                                                                                                                                                                                                                                                                                       |

Os smokes registram Flows próprios (`src/__smokes__/pointCloud.ts:214`, `rayScene.ts:245`, `fluidField.ts:1419`,
`support/volumeQuery.ts:145`, `support/workOwner.ts:36`).

## 4. O que os Flows já declaram

- **Slots** (`src/scene/flows/slots.ts:184-193`): `pool`, `bodies`, `pools`, `singleton`, `entities`, `texture`,
  `channel`, `target`, `work`. Nenhum diz se é leitura ou escrita: no `TransformFlow.ts:222-229`, `slot.pool(Transform)`
  é lido e `slot.pool(WorldTransform)` é escrito, com a mesma forma. Indicam escrita só o `target`, o `entities.owns`
  (`slots.ts:120-126`) e, em execução, `written()` nos canais (`slots.ts:261-266`).
- **Recursos WGSL** (`src/scene/shaders/WgslResource.ts:76-104`): o `provider` (`slot` 128 usos, `private` 138,
  `consumer` 69, `pool` 13, `scene` 1) e o acesso (`read`, `read_write`); `read_write` não prova escrita. O
  `{consumer}` liga um descritor de um Resource único da cena sem slot no Flow
  (`src/scene/consumers/strategies/SingletonResolver.ts:16-40`).
- **`ctx.produced`** (`FlowBinding.ts:189-193`; `ResourceSystem.ts:810-831`): a marca, por quadro e no `framePrepare`,
  de que o Flow escreve o descritor; um produtor só. O leitor consulta `isProduced` e não declara nada.
- **Canais temporais** (`src/scene/descriptors/GPUDescriptor.ts:103-110`): `lag ≥ 1` não depende da ordem dentro do
  quadro; `lag 0` depende de o escritor ter rodado antes.
- **Resources de trabalho** (`slot.work`): privados, mas outro Flow pode lê-los pelo schema (`ParticleFlow.ts:107-108`
  lê a hierarquia de profundidade do trabalho do `ForwardFlow`).

## 5. Os encaixes

Cada registro em `defaults.ts` tem um comentário de encaixe ("depois de X, antes de Y"). Os que mostram o limite do
esquema:

- `:690-691`: `skyOverflow` em −70,5, fracionária, para caber entre −70 e −71.
- `:534-535`: `rayScene` "registrada depois dos estágios que a escrevem" — a ordem de registro usada de propósito.
- `:519`, `:536`: `setGraph` e `fluidField` empatados em −50; `:573`, `:579`: `skyAmbient` e `environment` em −2.
- `:740` contra `:752`: o `EnergyFlow` tem prioridade 0, a mesma de FEM, MPM, SPH e PBF, e é registrado antes deles;
  pelo desempate roda antes desses solvers. Só fica certo porque mede o pool do LCP (`EnergyFlow.ts:56`), de
  prioridade 10.

## 6. Dependências que só a ordem fixa sustenta

1. **`MotionHistoryFlow`** (`MotionHistoryFlow.ts:96-114`): copia `WorldTransform` e os vértices com `frame.copy`
   antes de quem os escreve (prioridade 1000 em physics); lê os vértices por `resources.bufferOf`, sem slot. O
   Princípio VII (`constitution.md:112-122`) proíbe a cópia manual para guardar o quadro anterior.
2. **`framePrepare` pela ordem de instanciação**: a `RaySceneFlow` precisa das marcas `produced` já feitas
   (`RaySceneFlow.ts:323-325`); `EmitterFlow` e `DiffuseFlow` marcam `produced` no `framePrepare` e são registrados
   depois dela (`defaults.ts:721`, `:727`). Não conferido: se ela consulta essas marcas para as nuvens de pontos.
3. **Os alvos do quadro** (`FrameTargets`: color, depth, motion, reactive, light, overflow): escritos por
   `ForwardFlow`, `ParticleFlow`, `RefractionCompositeFlow`, `SkyCompositeFlow`, `SkyReactiveFlow`,
   `RefractionMotionFlow`, `SkyOverflowFlow`; lidos por `PostFlow` (que ainda limpa `overflow` depois de ler,
   `FrameTargets.ts:126-129`), `ShadowRequestFlow`, `AreaShadowFlow`, `FroxelReachFlow`, `RefractionDenoiseFlow`,
   `CloudFlow`. A ordem entre todos é só a prioridade.
4. **Leituras por `{consumer}` sem slot no leitor**: os slots do `ForwardFlow` (`ForwardFlow.ts:308-345`) não têm a
   iluminação global, os froxels, o atlas das vistas da luz, o céu, as nuvens nem o estado das luzes; os shaders do
   desenho os leem. Os escritores gravam no `dispatch` por cópia para o uniforme (`ProbeFlow.ts:592-599`,
   `FroxelFlow.ts:271`, `CloudNoiseFlow.ts:237`).
5. **Zerar e depois escrever na fatia atual de uma série**: os pedidos das texturas virtuais (`defaults.ts:611-612`) e
   os das páginas de sombra (`ShadowRequestFlow.ts:64-67`).
6. **`ParticleFlow.ts:260`**: testa `hzb.age(0) === 0`, que só vale se o `ForwardFlow` já chamou `written()` na mesma
   gravação (`DrawCulling.ts:446`).
7. **Física → transform pela fase**: o `LCPFlow` é dono da escrita de `Transform` (`LCPFlow.ts:199`) e o
   `TransformFlow` o lê por um `slot.pool` comum.
8. **Marcado no `framePrepare`, gravado no `dispatch`**: a radiância da refração, lida pela composição
   (`RefractionCompositeFlow.ts:119-133`).
9. **Acesso direto ao diretório** (`resources.bufferOf`, `textureViewOf`, `ensureAllocated`): cerca de 50 arquivos,
   por exemplo `ForwardFlow.ts` (22 ocorrências), `RefractionFlow.ts` (16), `CloudLightFlow.ts` (15), `ShadowFlow.ts`
   (14).

## 7. O que existe e o que não existe do resto

- **Alvos temporários**: descritores de textura de Resources, vivos enquanto o Resource vive. Não há reaproveitamento
  pelo tempo de vida no quadro; só a deduplicação por conteúdo da spec (`src/core/gpu/GpuResourceStore.ts:33-36`).
- **Ligar e desligar por quadro**: não há API. O que existe é o ciclo de vida por slot ausente
  (`FlowRuntime.ts:642-650`) e o retorno cedo no `dispatch` de cada Flow.
- **Várias vistas**: o `CameraFlow` calcula todas as câmeras, mas o desenho usa a primeira da cena. O
  `OffscreenRenderTarget` e o `CanvasRenderTarget` existem (`src/elements/scene/RenderTarget.ts`) e nenhum Flow os
  consome.
- **Medição**: `frame.marker` por fase e por Flow; o evento `gpuFrameTimed` com `phasesMs`, `flowsMs` e `passesMs`
  (`src/scene/events/EventMap.ts:312-325`).

## 8. Documentação que diverge do código

- O `FroxelReachFlow` é documentado como fase `forward` (`FroxelReachFlow.ts:41`) e registrado em `post`
  (`defaults.ts:700-704`).
- A lista de fases de `registerPresentationDefaults` (`defaults.ts:160`) omite `physics`.
- O comentário do `skyReactive` (`defaults.ts:697`) está acima do registro do `froxelReach`.
