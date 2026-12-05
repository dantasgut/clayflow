# Débitos técnicos do motor

**Estado em**: 2026-11-25 · levantados na spec `042-transporte-de-luz-unificado`

Cada débito tem a regra que ele contraria, a medida de hoje e o teste que impede que cresça. A tabela só encolhe: o
débito sai daqui quando o teste dele passa a exigir zero para aquele item.

## D1. Processamento na CPU por quadro

**Regra** (do projeto, desde o início): a CPU só repassa à GPU o que entra pelo JavaScript; nenhum processamento é
feito na CPU. Dado que muda por quadro se calcula na GPU; o que muda por evento (um recurso entrou, um pool foi
escrito, a tela mudou de tamanho) se escreve no evento.

**O limite da regra** (dito pelo usuário em 2026-11-26): "Há coisas na CPU que fazem parte da arquitetura, nem tudo
precisa ser removido, apenas conteúdo relacionado a cena, processamento de materiais, partículas, corpos, física, tudo
precisa estar na GPU, mas gerenciamento é CPU". O que é dívida: processar na CPU o conteúdo da cena (dado por entidade,
por partícula, por luz, por pixel). O que não é: gerenciar recursos — alocar, ligar, escolher quais passes gravar,
reagir a eventos. O gerenciamento tem lugar certo: o estado de um estágio muda só pela tabela de transições dele, em
reação a eventos do motor (`src/scene/flows/Flow.ts`). Estado de gerenciamento guardado em campos soltos, mudado por
um contador de quadros próprio ou pela chegada de uma promessa, é uma máquina de estados paralela: o defeito é esse,
e a correção é levá-la para a tabela, não para a GPU.

**A tabela abaixo ainda mistura as duas coisas**: o portão conta toda construção no caminho do quadro, sem separar
gerenciamento de conteúdo de cena. A reclassificação por estágio está por fazer (ver "Máquinas de estado paralelas").

**Como entrou**: sem justificativa válida. Os comentários que existem defendem o custo ("sem bloquear", "cópias de
buffer, sem kernel"), não a regra. Foi escrito nas specs 033, 034, 041 e 013 (de 2026-10-17 a 2026-11-20), várias
vezes depois de "nada na CPU por quadro" já constar como restrição no plano da própria spec. Não havia teste que
barrasse.

### Os portões

| Teste                                                  | O que mede                                                                                                                                                                                                                                                                                                                                                                                                                     | Regra                                                                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `src/elements/__tests__/noCpuPerFrame.test.ts`         | Lê o código de todo estágio (classe que estende `Flow` ou `RenderFlow`) e conta as construções de processamento no que roda a cada quadro: o `dispatch`, o manipulador de `framePrepare`, os métodos que eles chamam e os das classes do motor chamadas pelos campos do estágio. Conta laços, percursos de coleção, aritmética, `Math`, montagem de texto, `JSON.stringify`, vetores e mapas novos, `pack` e consulta ao mundo | Estágio novo: zero. Estágio da tabela: não piora, e a tabela (`cpuPerFrameDebt.ts`) acompanha quando ele melhora |
| `src/presentation/flows/__tests__/cpuPerFrame.test.ts` | Roda uma cena parada (sol e luz de área com sombra, céu, névoa, vidro, iluminação global) e lista os buffers que a CPU escreve na GPU a cada quadro                                                                                                                                                                                                                                                                            | Nenhuma escrita nova; a lista do teste só encolhe                                                                |

Limites dos portões: o primeiro conta construções, não custo (um laço sobre 4 luzes e um sobre 14 mil instâncias
contam igual), não entra em funções soltas de outros arquivos, e conta também o laço que só grava comandos da GPU; o
segundo usa uma cena só, sem nuvens, partículas, física nem superfícies animadas.

### A medida por estágio (2026-11-25)

50 estágios lidos; **38 processam na CPU por quadro**, somando **675 construções** (eram 3203 antes das
primeiras correções; o que só roda quando um evento marcou o estágio — `if (this.xDirty)` — não conta, nem a gravação dos
passes, a função passada a `frame.compute`/`frame.render`, desde 2026-11-27: gravar comandos é gerenciamento). O número
não chega a zero: a escolha de passes e as comparações de prontidão no `dispatch` são gerenciamento e a leitura do
código não as separa de processamento de conteúdo. A medida da dívida de fato é o que a CPU escreve na GPU por quadro
numa cena parada, que está em um buffer, o relógio. Limpos:
`LightStateFlow`, `CloudNoiseFlow`, `CloudFlow`, `FroxelReachFlow`, `AreaShadowFlow`, `ShadowMatrixFlow`, `ShadowRequestFlow`, `SkyFlow`, `SkyAerialFlow`, `SkyAmbientFlow`, `DebugFlow` e a
base `RenderFlow`.

| Estágio                       | Arquivo                                                 | Construções por quadro |
| ----------------------------- | ------------------------------------------------------- | ---------------------- |
| `FluidFieldFlow`              | `src/elements/fields/FluidFieldFlow.ts`                 | 68                     |
| `LCPFlow`                     | `src/elements/physics/flows/LCPFlow.ts`                 | 71                     |
| `ForwardFlow`                 | `src/presentation/flows/ForwardFlow.ts`                 | 2                      |
| `ShadowFlow`                  | `src/presentation/flows/ShadowFlow.ts`                  | 2                      |
| `CloudLightFlow`              | `src/elements/media/clouds/CloudLightFlow.ts`           | 1                      |
| `PBFFlow`                     | `src/elements/physics/flows/PBFFlow.ts`                 | 26                     |
| `SPHFlow`                     | `src/elements/physics/flows/SPHFlow.ts`                 | 24                     |
| `ProbeFlow`                   | `src/elements/lighting/ProbeFlow.ts`                    | 3                      |
| `RefractionFlow`              | `src/elements/lighting/refraction/RefractionFlow.ts`    | 1                      |
| `RaySceneFlow`                | `src/elements/raytrace/RaySceneFlow.ts`                 | 103                    |
| `SurfaceFlow`                 | `src/elements/geometry/SurfaceFlow.ts`                  | 40                     |
| `DiffuseFlow`                 | `src/elements/particles/DiffuseFlow.ts`                 | 25                     |
| `VirtualTextureFlow`          | `src/elements/material/virtual/VirtualTextureFlow.ts`   | 62                     |
| `EmitterFlow`                 | `src/elements/particles/EmitterFlow.ts`                 | 19                     |
| `XPBDFlow`                    | `src/elements/physics/flows/XPBDFlow.ts`                | 17                     |
| `FEMFlow`                     | `src/elements/physics/flows/FEMFlow.ts`                 | 16                     |
| `MPMFlow`                     | `src/elements/physics/flows/MPMFlow.ts`                 | 18                     |
| `FroxelFlow`                  | `src/elements/media/FroxelFlow.ts`                      | 1                      |
| `ParticleFlow`                | `src/presentation/flows/ParticleFlow.ts`                | 8                      |
| `SurfaceColliderFlow`         | `src/elements/physics/flows/SurfaceColliderFlow.ts`     | 13                     |
| `PostFlow`                    | `src/presentation/flows/PostFlow.ts`                    | 55                     |
| `CausticsFlow`                | `src/elements/lighting/caustics/CausticsFlow.ts`        | 1                      |
| `UIFlow`                      | `src/presentation/flows/UIFlow.ts`                      | 19                     |
| `SoftSurfaceFlow`             | `src/elements/physics/flows/SoftSurfaceFlow.ts`         | 12                     |
| `RefractionDenoiseFlow`       | `src/presentation/flows/RefractionDenoiseFlow.ts`       | 11                     |
| `TransformFlow`               | `src/elements/scene/flows/TransformFlow.ts`             | 3                      |
| `SoftEnergyFlow`              | `src/elements/physics/energy/SoftEnergyFlow.ts`         | 4                      |
| `SkyCompositeFlow`            | `src/presentation/flows/SkyCompositeFlow.ts`            | 11                     |
| `RefractionCompositeFlow`     | `src/presentation/flows/RefractionCompositeFlow.ts`     | 10                     |
| `SkyReactiveFlow`             | `src/presentation/flows/SkyReactiveFlow.ts`             | 8                      |
| `GraphFlow`                   | `src/scene/graph/GraphFlow.ts`                          | 6                      |
| `MotionHistoryFlow`           | `src/elements/scene/flows/MotionHistoryFlow.ts`         | 4                      |
| `RefractionVolumeRequestFlow` | `src/presentation/flows/RefractionVolumeRequestFlow.ts` | 3                      |
| `RefractionMotionFlow`        | `src/presentation/flows/RefractionMotionFlow.ts`        | 3                      |
| `SkyOverflowFlow`             | `src/presentation/flows/SkyOverflowFlow.ts`             | 2                      |
| `PbrTablesFlow`               | `src/elements/material/pbr/PbrTablesFlow.ts`            | 1                      |
| `CameraFlow`                  | `src/elements/scene/flows/CameraFlow.ts`                | 1                      |
| `EnergyFlow`                  | `src/elements/physics/energy/EnergyFlow.ts`             | 1                      |

### A contagem separada: o que é dívida (2026-11-26)

O portão conta toda construção no caminho do quadro. Pelo limite da regra (acima), só uma parte é dívida. 35 dos 38
estágios com contagem foram lidos e cada construção posta numa de quatro colunas (números aproximados, por leitura):

- **C — conteúdo de cena processado na CPU: é a dívida.** Calcular, montar ou empacotar a cada quadro dado da cena
  (por corpo, partícula, luz, entidade; uniformes recalculados e reescritos todo quadro).
- **G — gravação de comandos**: laços que só emitem despachos, desenhos e cópias, com a conta dos offsets deles.
- **R — gerenciamento de recursos**: prontidão de pipelines, busca por nome, capacidade, realocação, religação.
- **P — estado fora da tabela de transições**: contador próprio, modo trocado por comparação a cada quadro, chave de
  texto montada só para detectar mudança.

| Grupo                                                       | Portão | C    | G    | R    | P   |
| ----------------------------------------------------------- | ------ | ---- | ---- | ---- | --- |
| Física (9 estágios)                                         | 543    | ~157 | ~101 | ~276 | ~2  |
| Campos, partículas, raios, superfícies (6)                  | 516    | ~123 | ~81  | ~236 | ~25 |
| Apresentação e os demais (20)                               | 232    | 37   | 44   | 131  | 20  |
| Desenho, cáusticas e refração (já convertidos, não relidos) | 21     | 0    | —    | —    | —   |
| **Total**                                                   | 1312   | ~317 | —    | —    | —   |

As colunas vêm da leitura (aproximadas) e não fecham exatas com o portão: nos dois primeiros grupos a leitura foi
feita antes da correção abaixo e separou à parte o que era trabalho por evento contado por engano.

**Correção do portão**: ele só reconhecia a marca de evento com o nome terminado em `Dirty`. A marca chamada `dirty`
(`DiffuseFlow`, `EmitterFlow`, `SurfaceFlow`, `SurfaceColliderFlow`) e a guarda composta do `ColliderSet`
(`if (!this.dirty && this.hasCounts) return`) não casavam, e a reconstrução por evento inteira era contada como
trabalho por quadro: 669 construções em 11 estágios. O portão passou a reconhecê-las e a tabela caiu de 1981 para 1312.

**Onde está a dívida (C), do maior para o menor:**

| Fonte                                                                                                      | C aprox. | O que muda de fato a cada quadro                     |
| ---------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------- |
| O registro de parâmetros da simulação remontado por iteração nos 6 solvers (LCP, PBF, SPH, XPBD, FEM, MPM) | ~85      | só o tempo do campo (e o carimbo de contato, no LCP) |
| O uniform do campo dos fluidos e as tabelas por corpo e por superfície (`FluidFieldFlow`)                  | ~63      | o tempo e o avanço; o resto é reescrito igual        |
| `SurfaceColliderFlow.plan`: por colisor, a busca nos recursos e os parâmetros do cozimento                 | ~20      | os tempos das cópias, nas superfícies animadas       |
| `EmitterFlow.writeSteps`: quantas partículas nascem, o anel e o total emitido, na CPU                      | ~16      | tudo (é estado de simulação guardado na CPU)         |
| `SurfaceFlow`: os parâmetros por superfície ou vista avaliada                                              | ~15      | o tempo, nas superfícies animadas                    |
| `DiffuseFlow.writeParams`: ~40 campos por entidade e uma cópia por passo                                   | ~14      | o relógio, a semente e a contagem do fluido          |
| A tabela de ancoramento e a consulta ao mundo das superfícies no PBF e no SPH                              | ~14      | nada entre eventos                                   |
| As contagens e os parâmetros das fases de contato do LCP                                                   | ~14      | nada entre eventos                                   |
| `RaySceneFlow`: os parâmetros das hierarquias e a varredura das funções `material`                         | ~13      | nada entre eventos                                   |
| `ParticleFlow`: o registro por corpo e o uniform da conversão em argumentos                                | 12       | o passo do quadro; o resto é reescrito igual         |
| `PostFlow`, `TransformFlow`, `SoftEnergyFlow`, `EnergyFlow`, `VirtualTextureFlow`                          | ~16      | o tempo, a exposição e as contagens das séries       |

**A interface não é dívida.** A leitura tinha posto na coluna C os 16 do `UIFlow` (a árvore achatada e os quads
reescritos a cada quadro). Está errado pelo limite da regra: a interface não é conteúdo de cena (materiais, partículas,
corpos, física); é entrada da aplicação pelo JavaScript, e montar o desenho dela é da CPU. Refazer o achatamento com a
interface parada é desperdício, não violação — fica como otimização possível, fora desta lista.

Fora da contagem, achados na leitura: `ProbeFlow` escreve a cada quadro a contagem de quadros da série das sondas
(item M4); `UiTextLayout.layout` e algumas funções soltas chamadas por quadro não são seguidas pelo portão.

**Estado fora da tabela que ainda existe (P)**, por estágio: `RaySceneFlow` (as idades das hierarquias contadas em
campos, `tlasAge` e `Blas.age`, e a ação refazer/reajustar decidida a cada quadro); `FluidFieldFlow`, `PostFlow`,
`ParticleFlow`, `LCPFlow`, `PBFFlow`, `SPHFlow`, `MPMFlow` (chaves de texto montadas a cada quadro para detectar
mudança); `DiffuseFlow` (um contador de quadros usado como semente); `PbrTablesFlow` e `GraphFlow` (pendente →
gravado em campos); os estágios de composição do céu e da refração (religação por sondagem contra campos guardados).

### O que a CPU escreve na GPU a cada quadro numa cena parada (2026-11-25)

1 buffer, o relógio (eram 15; saíram os parâmetros da apresentação, os da iluminação global, os dois uniformes da ordenação da estrutura de raios, os parâmetros das hierarquias dela, os do desenho, os da câmera, os da refração, os da matriz de sombra, os da névoa, os argumentos da fila da refração, os das cáusticas, os passos do filtro da iluminação global e os da sombra de área):

| Buffer      | De quem           |
| ----------- | ----------------- |
| `time:Time` | o relógio da cena |

O relógio é a única entrada que a GPU não tem como obter sozinha (ela não tem relógio): fica como a única escrita
por quadro, num lugar só — o uniform `Time`, que desde a 042 leva também o quadro (`time.frame`) e o tempo simulado
(`time.simulated`) —, e todo o resto deriva dele dentro da GPU.

### O que roda, por estágio (leitura do código, 2026-11-25)

| Estágio                             | Onde                                                                                                             | O que roda na CPU a cada quadro                                                                                                                                                                 | Cresce com                              |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `ShadowFlow`                        | `src/presentation/flows/ShadowFlow.ts` (`dispatch`)                                                              | Os laços que gravam o plano do quadro (uma cópia, um despacho ou um desenho por item); o plano é montado por evento                                                                             | grupos de desenho, aglomerados, sprites |
| `SurfaceFlow`                       | `src/elements/geometry/SurfaceFlow.ts:463-469`, `888-978`, `984-997`, `1004-1068`                                | Chave de texto por superfície; por vista, procura a luz e o mapa de sombra no mundo e compara em texto com o anterior; câmera comparada com a guardada; `pack` e escrita por superfície animada | superfícies × vistas                    |
| `RaySceneFlow`                      | `src/elements/raytrace/RaySceneFlow.ts:695-750`, `860-871`, `922-937`, `1067-1070`, `1145-1199`                  | Percorre o material de cada entidade com expressão regular; decide por hierarquia; reescreve todas as regiões; contadores de idade                                                              | entidades, hierarquias                  |
| `FroxelFlow`                        | `src/elements/media/FroxelFlow.ts` (`dispatch`)                                                                  | O laço que copia as grades de densidade dos volumes para o buffer dos meios (uma cópia por volume com grade)                                                                                    | volumes com grade                       |
| `ForwardFlow` e `DrawCulling`       | `src/presentation/flows/ForwardFlow.ts` (`recordSteps`), `DrawCulling.ts` (`ready`, `recordEarly`, `recordLate`) | Corrigido na 042 (ver abaixo). Restam os laços que regravam os desenhos e os despachos do plano (M1) e a conferência da prontidão (M2)                                                          | grupos de desenho                       |
| `MotionHistoryFlow`                 | `src/elements/scene/flows/MotionHistoryFlow.ts:87-119`                                                           | Cópia manual dos vértices para os anteriores, por geometria (a constituição VII proíbe por nome)                                                                                                | geometrias                              |
| `EmitterFlow`                       | `src/elements/particles/EmitterFlow.ts:170-171`, `316-370`                                                       | O estado da simulação guardado na CPU (`accumulator`, `head`, `emitted`); os parâmetros por passo                                                                                               | emissores × passos                      |
| `FluidFieldFlow`                    | `src/elements/fields/FluidFieldFlow.ts:735-901`                                                                  | `filter` e `reduce` dos corpos; o uniforme inteiro com as tabelas; `JSON.stringify` como detector                                                                                               | corpos, superfícies colisoras           |
| `ParticleFlow`                      | `src/presentation/flows/ParticleFlow.ts:428-471`, `513-528`                                                      | Um objeto por corpo e uma chave de texto por corpo                                                                                                                                              | corpos de partículas                    |
| `CameraFlow`                        | `src/elements/scene/flows/CameraFlow.ts:218-229`, `338-391`                                                      | Percorre as câmeras; contador de quadros; a sequência de Halton; chave de texto; escrita todo quadro                                                                                            | câmeras                                 |
| `ProbeFlow`                         | `src/elements/lighting/ProbeFlow.ts` (`dispatch`)                                                                | Os dois laços que gravam comandos (os três passes do filtro; um despacho por classe de material na onda de raios) e o repasse de 4 bytes da contagem de quadros da série das sondas             | passes do filtro, classes de material   |
| `RefractionFlow`                    | `src/elements/lighting/refraction/RefractionFlow.ts` (`writeParams`, `measureQueue`, `syncPaths`, `syncEnds`)    | Contador de quadros; a borda do corte de câmera; a leitura de volta da fila e das rodadas para dimensionar o quadro seguinte                                                                    | constante                               |
| `CausticsFlow`                      | `src/elements/lighting/caustics/CausticsFlow.ts` (`dispatch`)                                                    | Os laços dos passes (rebotes × blocos de fótons), a conferência da prontidão dos kernels                                                                                                        | rebotes, blocos, kernels                |
| `PostFlow`                          | `src/presentation/flows/PostFlow.ts:561-583`, `736-757`, `786-789`                                               | Escrita incondicional da apresentação, de cada efeito e do antisserrilhado; religação sem comparar                                                                                              | efeitos                                 |
| `UIFlow`                            | `src/presentation/flows/UIFlow.ts:158-162`                                                                       | Achata a árvore da interface e envia todo quadro                                                                                                                                                | elementos                               |
| `DiffuseFlow`, `PBFFlow`, `LCPFlow` | `DiffuseFlow.ts:387-466`; `PBFFlow.ts:333-413`; `LCPFlow.ts:831-900`                                             | Os parâmetros inteiros por iteração, quase todos constantes                                                                                                                                     | corpos × passos                         |
| `SurfaceColliderFlow`               | `src/elements/physics/flows/SurfaceColliderFlow.ts:378-450`                                                      | Por colisor animado: `pack`, escrita e vetor novo                                                                                                                                               | colisores                               |
| `TransformFlow`                     | `src/elements/scene/flows/TransformFlow.ts:267-309`, `437-445`                                                   | O tempo por grupo de função; refaz os pares em toda escrita de registro                                                                                                                         | grupos                                  |
| `GraphFlow`                         | `src/scene/graph/GraphFlow.ts:142-154`                                                                           | Por grafo ativo: procura nos descritores                                                                                                                                                        | grafos                                  |

Não lidos por inteiro no levantamento (a contagem do portão os cobre; a descrição acima não): `SPHFlow`, `MPMFlow`,
`XPBDFlow`, `FEMFlow`, `EnergyFlow`, `SoftEnergyFlow`, `VirtualTextureFlow`, e partes de `ForwardFlow`, `ShadowFlow`
e `PostFlow`.

### As causas que se repetem

1. **Não há relógio de quadro na GPU.** Cada estágio conta os quadros na CPU e escreve num uniforme: `ShadowMatrixFlow`,
   `CameraFlow`, `AreaShadowFlow`, `RefractionFlow`, `CausticsFlow`, `FroxelFlow`, `DiffuseFlow`, `DrawCulling`.
2. **Mudança detectada por texto na CPU** (`JSON.stringify`, `join`, chaves guardadas em campo privado), em vez de
   evento ou de série temporal: cerca de dez estágios.
3. **A posição da câmera ativa lida do `Transform` na CPU** (`SurfaceFlow`). Com a câmera
   movida por hierarquia ou por função essa posição pode não ser a de mundo — por conferir. (O slot da câmera ativa,
   que cada estágio resolvia todo quadro, saiu de todos: ver os corrigidos.)
4. **Estado guardado na CPU entre quadros** (contadores, valores anteriores, estado de simulação), que também contraria
   o princípio VII da constituição (a série temporal).

### Máquinas de estado paralelas (levadas à tabela de transições)

Estágios que guardavam estado de gerenciamento fora da tabela, com contador próprio ou promessa de leitura. O motor
ganhou os eventos para a correção (`timerElapsed`, `readDelivered`) e os cinco achados foram migrados:

| Estágio              | O que guardava fora da tabela                                              | Como ficou                                                                                                       |
| -------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `ForwardFlow`        | o modo do descarte (contador de quadros, leitura por promessa)             | estados `cull` e `direct`; as esperas pelo relógio da cena; as medidas por `readDelivered`                       |
| `CausticsFlow`       | o intervalo das emissões (resto do quadro do relógio no `dispatch`)        | estados `emit` e `hold`; `frameRecorded` pede a espera                                                           |
| `RefractionFlow`     | a leitura das medidas do traçado (`reading`, `measured`, `measureDirty`)   | estados `idle` e `reading`; `frameRecorded` pede a leitura                                                       |
| `VirtualTextureFlow` | a cadência da leitura da lista das alocações (contador de quadros pulados) | estados `loading` e `resting`; as leituras por `readDelivered`, com a marca do pedido (`tag`)                    |
| `LCPFlow`            | a amostragem do contador de excedente (passos contados, `setTimeout`)      | estados `running` e `reading`; uma amostra a cada 60 quadros do relógio da cena (era a cada 60 passos da física) |

No portão, as texturas virtuais baixaram de 116 para 70 e os contatos de 231 para 230: o tratamento das leituras saiu
do caminho do quadro.

Não é o caso: o `GraphColorer` lê de volta com `await`, mas dentro de um procedimento de uma vez só (a coloração de
um grafo, com os seus próprios envios), não como estado guardado entre quadros.

Levantados por busca das leituras de volta na produção; estado de gerenciamento que não passa por leitura (um modo
guardado num campo e mudado por comparação a cada quadro) ainda não foi procurado estágio por estágio.

### ⚠ O que só sai com mudança no motor

Estes restos não se resolvem dentro de um estágio: pedem uma peça nova no motor (`src/scene`). Enquanto ela não
existir, o portão não chega a zero nos estágios afetados.

| Débito                                                        | O que falta no motor                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Quem fica preso                                                                                                                                                                               |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1. Os comandos do quadro são regravados todo quadro**      | Guardar a lista de comandos de um estágio entre quadros e só refazê-la por evento (no desenho, os pacotes de desenho do WebGPU; no cálculo não há equivalente pronto: a lista tem de ser do motor). Hoje o `dispatch` percorre o plano e grava item a item.                                                                                                                                                                                                                                                                                                                                                                           | `ShadowFlow` (os 8 que restam: um despacho ou desenho por grupo, aglomerado ou fonte de sprites) e todo estágio com um comando por item.                                                      |
| **M2. O motor não avisa a prontidão dos pipelines**           | Um evento quando um pipeline de um estágio deixa de estar pronto (uma fonte que some: `waiting`), quando o objeto dele é trocado por outro (a recompilação com outras funções de cena) e quando um kernel de `FlowWork` (`work.pipelines.kernel`) fica pronto ou é rejeitado. Sem isso, guardar o pipeline pronto num plano é errado (o teste dos limites de ligação pegou isso nas sondas em 2026-11-26): o `dispatch` busca cada um pelo nome e confere a prontidão a cada quadro — um laço por estágio. E o estágio que espera um kernel de trabalho se mantém marcado até ele ficar pronto; se for rejeitado de vez, não termina. | `ShadowFlow`, `ProbeFlow`, `RefractionFlow`, `CausticsFlow`, `CloudLightFlow` (um laço de conferência cada); `ShadowFlow` também pelos kernels das caixas dos aglomerados e dos sprites.      |
| **M3. A marca de produção vive na CPU**                       | Um carimbo do quadro por geometria, escrito pela GPU, no lugar de `isProduced`/`producedChanged`; os consumidores passam a ler o carimbo nos kernels e a despachar de forma indireta.                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `SurfaceFlow` (o limiar da câmera, `refreshDistance`), `RaySceneFlow`, `MotionHistoryFlow`, `ShadowFlow` (o bit de malha que se deforma).                                                     |
| **M4. A contagem de quadros de uma série só existe na CPU**   | A série temporal expor à GPU a contagem de quadros e a idade das fatias (`frames`, `age`), num lugar só, escrito pelo motor. Hoje quem precisa delas num kernel as repassa por conta própria: uma palavra por quadro ou um bit reescrito quando muda.                                                                                                                                                                                                                                                                                                                                                                                 | `ProbeFlow` (as sementes, o rodízio e a rotação saem da contagem da série das sondas: 4 bytes por quadro), `ShadowMatrixFlow`, `FroxelFlow`, `CloudNoiseFlow`, `ShadowFlow` (o bit da idade). |
| **M5. As peças de cálculo escrevem um uniforme por gravação** | `FrameUniforms` (uma região de uniform escrita a cada `record`) é o molde de `PrefixSum`, `RadixSort`, `Compaction`, `Reduce` e `CountToArgs`: os argumentos quase nunca mudam de um quadro para o outro e são reescritos todo quadro. O `CountToArgs` ganhou a preparação de argumentos fixos (`prepareFixed`/`recordFixed`); falta o mesmo nas outras e migrar quem usa.                                                                                                                                                                                                                                                            | `RaySceneFlow` (a ordenação), `FluidFieldFlow`, `ParticleCulling`, os nós de conjuntos.                                                                                                       |

### Ordem de correção

1. O relógio único na GPU (a única escrita por quadro), com os contadores e as sequências derivados dele.
2. A câmera ativa num lugar só.
3. A mudança por evento ou pela série, no lugar das chaves de texto.
4. Os estágios de luz (a spec 042 já mexe neles): sombra, céu, nuvens, névoa, iluminação global, refração,
   cáusticas, sombra de área.
5. O resto: desenho, estrutura de raios, superfícies, física, partículas, interface, pós.

Corrigidos na 042 até aqui:

- o detector de mudança das luzes da sombra de área (uma chave de texto por luz), `61e2fd69`;
- a contagem das luzes do estado das fontes, `6b6333ce`;
- o relógio único: o uniform `Time` com o quadro e o tempo simulado, lido pelos shaders (`timeResource`);
- o estágio da câmera: a sequência da amostra (Halton) e os quadros desde o corte calculados na GPU
  (`camera_publish`, `CameraMatrices.history`), o corte como contagem (`Camera.cut()` soma um; nada na CPU o
  desliga), os parâmetros escritos só em evento — de 49 para 2 construções;
- a refração: o quadro, o tempo e a origem da sequência saem do uniform e do estágio (o relógio da cena e os quadros
  desde o corte das matrizes da câmera);
- a câmera ativa num lugar só: cada `Camera` tem o uniform `view` com o próprio slot, escrito pelo estágio da câmera
  por evento; o resolver `Camera.view` liga o da primeira câmera e os shaders leem `cameras[active_camera.slot]`
  (`activeCameraResource`). Saiu o slot da câmera dos uniforms e do preparo por quadro da refração, da iluminação
  global, do céu, da matriz e dos pedidos de sombra, da sombra de área, da névoa, das nuvens, do desenho, do descarte,
  das partículas e do pós (51 shaders);
- a matriz de sombra (`ShadowMatrixFlow`), de 19 para 0: a posição da sequência da amostra (Halton pelo quadro do
  relógio), a lente da câmera (o plano distante e o pixel, dos parâmetros dela e da altura do alvo) e a continuidade da
  série (a idade que a própria série temporal guarda, num bit dos parâmetros reescrito só quando muda — o carimbo de
  quadro que chegou a ficar no referencial era uma contagem paralela à da série e saiu) no kernel; os parâmetros
  escritos só em evento. A
  sequência de Halton passou a ser uma só (`sample_halton`, em `sampling.wgsl`), usada também pela câmera;
- os pedidos de sombra (`ShadowRequestFlow`), de 12 para 0: as vistas vivas e os parâmetros refeitos só por evento (o
  pool dos mapas ou o atlas enviados, um recurso que entra ou sai, um pool realocado) e a profundidade religada só
  quando é outra;
- o céu (`SkyFlow` 18 → 0, `SkyAerialFlow` 7 → 0, `SkyAmbientFlow` 1 → 0): a cópia do sol para os parâmetros do céu só
  quando as luzes ou o céu são enviados, a conferência da atmosfera só quando o céu é enviado, as tabelas ligadas só
  por evento. A cópia do sol continua sendo conta na CPU (normalizar a direção, cor × lux), agora no evento de entrada
  e não por quadro; ela sai de vez com o sol declarado uma vez (042, história 6). Ficam os três estágios de
  composição do céu (`SkyCompositeFlow`, `SkyOverflowFlow`, `SkyReactiveFlow`: 21), com o resto da apresentação.

- a superfície adaptativa: o slot da câmera ativa saiu dos parâmetros dela (`active_camera`; sem câmera, a variante
  só com a curvatura). A câmera e o critério das vistas (a luz, o mapa) deixaram de ser lidos e comparados a cada
  quadro: só quando o `Transform` da câmera, a câmera, uma luz ou um mapa são enviados (119 → 110). **Resta**: a
  comparação com o limiar (`refreshDistance`) ainda é conta na CPU, agora no evento — com a câmera andando, roda todo
  quadro. Para sair de vez, a decisão de refazer a malha tem de ir para a GPU, e com ela a marca de produção que a
  estrutura de raios, o histórico de movimento e a sombra consultam na CPU (`isProduced`): um carimbo do quadro por
  geometria, lido pelos kernels deles;
- a sombra por páginas (`ShadowFlow`), de 168 para 8: as vistas vivas, os grupos, os aglomerados, as fontes de
  sprites, as ligações e os parâmetros refeitos só por evento, e o que o `dispatch` grava montado junto (um plano:
  as etapas com as invocações, as cópias das contagens, os desenhos). Saíram as três chaves de texto e o
  `JSON.stringify` dos parâmetros. A continuidade das séries é vista por comparação (`age(1)`), e o recomeço
  atendido reescreve os parâmetros. O motor ganhou o evento `producedChanged` (a marca de produção de um descritor
  mudou), no lugar da consulta por quadro a `isProduced`. Os 8 que restam são os laços do `dispatch` que gravam os
  comandos (um por grupo, aglomerado ou fonte); o que ainda não está pronto (um pipeline por compilar, um buffer por
  alocar) mantém o estágio marcado até ficar.

- o uniforme das nuvens (`CloudNoiseFlow`), de 129 para 0: o que muda a cada quadro é montado na GPU pelo kernel
  `cloud_frame.wgsl` — os deslocamentos do vento (vento × tempo, reduzidos ao período), o quadrado de cobertura e a
  grade do cache encaixados na câmera, a base e o pivô do mapa visto do sol, a página do volume de τ, o quadro e a
  duração do quadro — a partir do relógio, da câmera ativa e do que vem da cena; o registro é copiado para o uniforme
  que os shaders leem (`CloudLayer.frameParams`). A CPU só escreve `params` (o que vem da cena) quando a camada, o
  céu, as luzes ou uma função mudam. Saiu a leitura da posição da câmera no `Transform`. **Resta**, no evento de
  entrada e não por quadro: as contas do que vem da cena (o ajuste da fase pelo diâmetro, as assinaturas do conteúdo
  por FNV-1a de texto, os campos do tempo); com o sol andando a cada quadro, o evento é a cada quadro. A conta do
  vento passou de f64 para f32 (o relógio do uniforme é f32): 4 mm de passo a 36 km de deslocamento;

- a marcha e a luz das nuvens (`CloudFlow` 32 → 0, `CloudLightFlow` 30 → 0): as ligações, os pipelines e as
  invocações de cada passe refeitos só por evento (a camada ou uma função dela enviadas, os slots, a tela, um pipeline
  pronto) ou quando a profundidade da cena é outra; o `dispatch` da luz grava um plano com os pipelines já
  resolvidos, em linha reta. Enquanto um alvo não foi alocado ou um pipeline não ficou pronto, o estágio segue
  marcado;

- a névoa (`FroxelFlow` 77 → 1, `FroxelReachFlow` 7 → 0): os parâmetros do quadro montados na GPU pelo kernel
  `media_froxel_frame.wgsl` — a última fatia pela câmera ativa e pelos volumes (com o arredondamento em passos de
  25 %), a sequência das amostras (Halton pelo quadro do relógio), o tempo e a validade do histórico (a fatia do
  quadro anterior da série do registro: a mesma última fatia e a mesma grade) — e copiados para o uniforme que os
  shaders leem (`Froxels.frameParams`). Saíram o contador de quadros, a última fatia e a grade guardados na CPU entre
  quadros e a leitura da posição da câmera. Os registros dos volumes, as funções de densidade e as ligações só por
  evento. O 1 que resta é o laço das cópias das grades de densidade (item M1). O caso `beam-gap` do smoke das nuvens
  media a borda do feixe num quadro só da grade, e o resultado dependia da fase da sequência (falhava com outro tempo
  de assentamento também antes): passou a medir a média de 16 quadros;

- a iluminação global (`ProbeFlow`), de 138 para 2: o registro do quadro montado na GPU pelo kernel `gi_frame.wgsl` —
  o canto de cada cascata em volta da câmera ativa (ou do centro da autoria), a primeira sonda do rodízio, a rotação
  dos raios e o tempo — e copiado para o uniforme que os shaders leem (`GlobalIllumination.frameParams`). Saíram a
  leitura da posição da câmera no `Transform`, a rotação e o rodízio calculados na CPU, a montagem do uniforme inteiro
  a cada quadro e as listas e contas do `dispatch` (um plano montado por evento). A marca "a cena mudou" continua
  vindo do envio dos pools e só reescreve os parâmetros quando o valor muda. Por quadro a CPU repassa 4 bytes: a
  contagem de quadros da série das sondas, que só existe na CPU (item M4). Os 2 que restam são laços de comandos
  (item M1). A onda de raios (`RayWave`, usada também pela refração, pelas cáusticas e pelo campo dos fluidos) deixou
  de montar nomes de pipeline e contar invocações a cada quadro;

- a refração (`RefractionFlow`), de 124 para 5: as ligações, os tamanhos, os kernels e o plano do despacho refeitos só
  por evento, ou quando o alvo do pedido ou o do gradiente são outros (quem os aloca é o desenho; a comparação é de
  identidade). As contagens lidas de volta da GPU (a fila e as rodadas com caminho vivo) continuam decidindo quantos
  blocos e rodadas despachar e o tamanho das vagas, mas a conta roda quando a leitura chega, não a cada quadro. Saíram
  os nomes de pipeline montados e as listas de prontidão refeitas a cada quadro. Os 5 que restam são os laços dos
  passes (item M1) e a conferência da prontidão (item M2). A janela das 30 últimas contagens da fila e das rodadas
  com caminho vivo é uma série temporal na GPU (`refraction_measure`): o kernel `refraction_measure.wgsl` a guarda e
  entrega as maiores dela. **Dimensionar é gerenciamento e é da CPU**: os blocos e as rodadas a despachar, os pixels
  de um bloco e as páginas dos fins de caminho saem dessas medidas no preparo do estágio, por evento. Uma primeira
  versão (registro `8fb508be`) levou também essas regras para o kernel; foi desfeita. A leitura entra pela tabela de
  transições do estágio (`idle` e `reading`): enviado um quadro que gravou as medidas (`frameRecorded`), o estágio
  pede a leitura (`ctx.read`), e a chegada (`readDelivered`) guarda as medidas e marca o estágio — saíram os campos
  soltos que faziam esse papel (`reading`, `measured`, `measureDirty`). As medidas trazem a tela e o teto de rodadas
  para que foram tiradas; as de outra tela são descartadas;
- os argumentos de despacho pela contagem (`CountToArgs`): com argumentos fixos, o uniform é escrito na preparação e
  gravar só despacha (`prepareFixed`/`recordFixed`); a fila da refração usa. As demais peças de cálculo seguem com o
  uniforme por gravação (item M5);

- as cáusticas (`CausticsFlow`), de 48 para 7: a semente das emissões e o tempo passam a ser lidos do relógio da cena
  pelos kernels (`time.frame`, `time.simulated`) — saíram o contador de emissões e o de quadros guardados na CPU; os
  parâmetros só com o que vem da cena, escritos quando mudam (o envio deles a cada quadro também acordava o estágio das
  sondas todo quadro); as ligações, os tamanhos e o plano por evento. Restam os laços dos passes (item M1), a
  conferência da prontidão (item M2). O intervalo das emissões (`interval`) é o estado do estágio (`emit` ou
  `hold`), mudado pela tabela de transições: enviado o quadro da emissão, o estágio pede a espera ao relógio da cena
  (`ctx.timer`) e não grava nada até ela vencer. Uma primeira versão (registro `a355cd7b`) decidia o intervalo num
  kernel e a CPU gravava sempre todos os passes, com ~2 ms de despachos vazios por quadro sem emissão: era
  gerenciamento, e foi desfeita (com intervalo 4 e 1 048 576 fótons, 10,0 ms por quadro contra 38,9 ms com intervalo 1);
- **um defeito meu corrigido nos planos de despacho** (sombra por páginas, luz das nuvens, sondas, refração,
  cáusticas): eu guardava no plano os pipelines prontos, e o motor não avisa quando um deixa de estar pronto nem
  quando o objeto é trocado. O plano agora guarda só os nomes e as contagens, e o `dispatch` busca e confere a cada
  quadro, como antes da conversão. Custa um laço por estágio (por isso a tabela subiu 1 em quatro deles e a luz das
  nuvens voltou a ela com 1), e sai com o item M2;

- a sombra de área (`AreaShadowFlow`), de 17 para 0: a posição da sequência do sorteio (o pixel do bloco 2 × 2 e o
  deslocamento no painel) passa a ser o quadro do relógio da cena, lido pelo kernel — saiu o contador de quadros da
  CPU; as luzes, os parâmetros, as ligações e os pipelines só por evento, ou quando a profundidade da cena ou a lista
  das luzes é outra. No caso `rect-shadow` da iluminação o erro maior passou de 1,94 % para 2,35 % (limite 5 %): a
  sequência é a mesma, em outra fase;

- o desenho (`ForwardFlow` com o descarte, `DrawCulling`), de 205 para 9:
  - **o modo do desenho é o estado do estágio.** O `DrawCulling` tinha uma máquina de estados paralela: o modo (as
    listas montadas pela GPU ou o desenho direto) em campos soltos, com um contador de quadros próprio e a chegada de
    uma leitura de volta. Uma primeira correção (registro `08096b88`) levou a decisão para um kernel na GPU; sem saber
    o modo, a CPU gravava sempre os dois caminhos e o desenho de cenas pequenas dobrou de custo — era gerenciamento, e
    foi desfeita. Agora o modo é o estado do `ForwardFlow` (`cull` ou `direct`) e muda só pela tabela de transições:
    a espera é do relógio da cena (`timerElapsed`), as medidas da GPU chegam como evento (`readDelivered`) e a
    transição decide. A GPU só produz as medidas e a política da oclusão;
  - a preparação (materiais que faltavam, funções `material`, ligações, projeção da câmera, fundo, tabelas e caixas do
    descarte, parâmetros) só quando um evento marca o estágio, ou quando uma comparação por quadro vê outro valor no
    que o motor não avisa (os grupos, a profundidade, o formato e as amostras do alvo, os valores do `Subsurface`, o
    reflexo da `Refraction`, o modo do antisserrilhado, o passe de profundidade e o descarte dos `FrameTargets`);
  - os desenhos de cada passe viraram um plano montado por evento: os nomes dos pipelines, a malha e o byte dos
    argumentos de cada grupo;
  - o tempo das funções `material` é lido do relógio da cena (`time.simulated`): saiu a escrita dos parâmetros do
    desenho a cada quadro;
  - eventos novos do motor: `resourceAllocated` (um descritor sob demanda alocado depois da inserção), para o plano
    ver chegar os buffers que antes ele conferia a cada quadro; e, na tabela de transições, `timerElapsed` (a espera
    pedida com `ctx.timer(quadros)`, pelo relógio da cena) e `readDelivered` (a leitura pedida com `ctx.read`), mais
    a transição condicional (`route`) e a que fica no estado (sem `to`).
  - **Custo medido** (1280 × 720, M4, cena de caixas à vista, onde as listas não se pagam): 0,11 ms com 25 caixas
    sem MSAA, 0,15 ms com MSAA 4×, 0,20 ms com 2500 caixas — igual ao desenho com o descarte desligado e ao de antes
    da 042.
  - Restam os laços que regravam os desenhos e os despachos (item M1), a conferência da prontidão (item M2) e a
    continuidade das séries repassada nos parâmetros (item M4);

- **os parâmetros das iterações dos seis solvers (XPBD, FEM, MPM, SPH, PBF, LCP)**, a maior fonte de conteúdo de cena
  processado na CPU: o registro de parâmetros era remontado a cada iteração de todo quadro, e só o tempo dos campos
  mudava. O relógio da cena (`Time`) passou a expor os passos da física — a base de tempo da série, o índice do
  primeiro passo do quadro e a contagem de passos dados — e os kernels tiram deles o tempo de cada substep
  (`step_clock.wgsl`); cada região leva só a iteração dela. Os registros são escritos quando um evento marca (os slots,
  os colliders, a física, a gravidade ou a física de uma superfície enviadas) ou quando a contagem do pool, o passo ou
  o teto de passos do relógio é outro. No SPH e no PBF saíram junto a tabela do ancoramento e a consulta ao mundo das
  superfícies a cada quadro, e o preparo da vizinhança. No portão: XPBD 41 → 20, FEM 38 → 16, MPM 36 → 18,
  SPH 98 → 24, PBF 102 → 26.
  - A duração do substep: no XPBD e no FEM (substeps fixos) o kernel a tira do relógio; no MPM, no SPH e no PBF (os
    substeps saem do passo estável, que já depende do passo do relógio) ela fica um parâmetro escrito por evento, em
    precisão dupla. Calculada no kernel em precisão simples mudava o último dígito e o SPH divergia da referência.
  - Verificado: os smokes `trajectories` e `particles` idênticos bit a bit às referências, nas três taxas de quadro;
    nenhuma referência regravada.
  - **O LCP** (172 → 71) segue o mesmo molde, com duas diferenças: o carimbo dos substeps, que ele contava num
    campo próprio, sai do relógio da cena (`time.stepCount`, em `rb_clock.wgsl`; a gravação tira dele a paridade da
    região do warm start que zera), e as contagens dos pools, os parâmetros das fases de contato, as capacidades e a
    broadphase só são refeitos por evento. A lista de poses a publicar é comparada campo a campo, sem chave de texto.
    Verificado bit a bit no `trajectories`; `rigidContacts` e `contactSet` passam;

- **o campo dos fluidos (`FluidFieldFlow`), de 208 para 77**: a preparação inteira (os corpos e as contagens, as
  capacidades, a grade, as regiões da junção, o uniform do campo com as tabelas por corpo e por superfície — e a
  consulta ao mundo das superfícies —, as ligações dos kernels) rodava a cada quadro, e o uniform do campo era
  reatribuído em todo quadro que simulava porque três valores dele mudavam: o tempo simulado, se o quadro avançou e
  quanto avançou. Os kernels passam a ler os três do relógio da cena (`time.simulated`, `time.steps`,
  `time.stepDt`), e a preparação só roda quando um evento marca (os corpos e os slots, um pool ou um recurso
  realocado, a física, a gravidade, o ar ou a física de uma superfície enviados) ou quando a revisão dos materiais da
  estrutura de raios é outra. Uma preparação que fez um buffer crescer roda de novo no quadro seguinte, porque a C2
  o realoca depois dela. Por quadro ficam: se a simulação avançou (o campo é refeito) e a gravação. Restam no portão
  a gravação dos passes e as peças de cálculo que escrevem um uniforme por gravação (item M5);

- **os emissores (`EmitterFlow`), de 36 para 19** — o único estado de simulação que ainda vivia na CPU: o
  acumulador, a posição no anel e o total emitido de cada emissor, com a CPU decidindo a cada passo quantas partículas
  nasciam. O kernel de criação passa a contar pelo relógio da cena (`emit_clock.wgsl`): a taxa por passo em ponto fixo
  e a base do emissor (onde ele estava no passo global do último evento) são escritas por evento, e as partículas
  devidas até o passo global g saem de uma conta em inteiros — a mesma sequência em qualquer taxa de quadros. O passe
  de criação é gravado com o teto do que um passo cria (a parte inteira da taxa mais um), sem a CPU saber quantas
  nascem. O dado do emissor (taxa, vida, semente, forma) é comparado a cada quadro: o motor não avisa a mudança dele.
  - A conta em inteiros é exata (o total emitido é a taxa vezes o tempo); o acumulador antigo, em precisão dupla,
    errava por uma partícula em taxas como 333/s ou 45,5/s. Nas taxas das cenas de teste a sequência é a mesma.
  - Uma referência regravada: `rates/emit` do smoke `extensionPoints` (a posição de nascimento é `sin(tempo)`, e o
    tempo do passo, agora calculado em precisão simples no kernel, muda no último dígito). O estado segue igual nas
    três taxas de quadro;

- **as partículas secundárias (`DiffuseFlow`), de 38 para 25**: os ~40 parâmetros por entidade, mais uma cópia por
  passo, eram remontados a cada quadro, e um contador de quadros próprio servia de semente da geração. A duração, o
  tempo de cada passo e a semente (os passos da física dados, `time.stepCount`) saem do relógio da cena nos kernels;
  os parâmetros são escritos quando um evento marca (as entidades e os slots, as secundárias, a física ou a gravidade
  enviadas) ou quando as partículas do fluido no pool ou o teto de passos do relógio são outros;

- **os colisores de superfície (`SurfaceColliderFlow`), de 33 para 14**: a cada quadro o estágio percorria os
  recursos de cada colisor para saber se ele era movido por função ou hierarquia e, nos animados, remontava os tempos
  das cópias e os parâmetros da superfície e das passadas. As cópias do quadro e o tempo de cada uma saem do relógio
  da cena no kernel (`scb_copies`, `scb_time`); os parâmetros são escritos quando um evento marca. Por quadro fica só
  a contagem de cópias a despachar. Duas referências regravadas: `animated/bodies` e `animated/fluid` do smoke
  `parametricSurfaces` (o último dígito do tempo da superfície animada; os critérios físicos do caso passam e as
  cópias por taxa de quadros são as mesmas);

- **as superfícies paramétricas (`SurfaceFlow`)**: a superfície animada (ou com espaço na cena) tinha os parâmetros
  empacotados e escritos a cada quadro só porque o tempo mudava. Os kernels da avaliação leem o tempo do relógio da
  cena (`time.simulated`: o mesmo valor de antes, bit a bit) e os parâmetros só são escritos para a superfície que um
  evento marcou ou cuja câmera andou além do limiar. O número do portão ficou em 40: ele não reconhece a marca por
  superfície (`st.stale`) e segue contando o bloco;

- **a estrutura de raios (`RaySceneFlow`), de 124 para 112**, e um buffer a menos escrito por quadro:
  - os parâmetros das hierarquias (uma região por hierarquia de baixo e a de cima) eram reescritos iguais a cada
    quadro: agora só quando o leiaute é refeito ou o material dos sprites é enviado;
  - as funções `material` de todas as entidades eram percorridas a cada quadro para ver se o código mudou: agora só
    quando um evento as marca (uma função enviada, um registro do ponto `material` escrito, as entidades);
  - **a idade das hierarquias saiu dos campos próprios** (`tlasAge` e a `age` de cada hierarquia de esferas,
    contadas a cada quadro): gravada uma topologia nova, o estágio pede a espera ao relógio da cena (`ctx.timer`, no
    `frameRecorded`) e a seguinte fica marcada quando ela vence (`timerElapsed`). A cadência é a mesma — oito quadros
    de reajuste entre duas topologias — e o teste de unidade dela passa sem mudança.
  - Restam no portão as conferências de buffers e de kernels por quadro e a decisão construir / reajustar por
    hierarquia, que depende da marca de produção das geometrias (item M3);

- **as partículas (`ParticleFlow` com o descarte, `ParticleCulling`), de 68 para 13**: o registro de cada corpo
  para o descarte era remontado a cada quadro, o uniforme da conversão da contagem em argumentos era reescrito igual
  por corpo a cada gravação, e o avanço do quadro ia num uniforme próprio. O descarte só é sincronizado quando um
  evento marca (os corpos e os slots, um pool ou um recurso realocado) ou quando ele é ligado ou desligado nos alvos;
  a conversão usa os argumentos fixos (`prepareFixed` / `recordFixed`); o sprite lê o avanço do quadro do relógio da
  cena, e o uniforme `ParticleFrameParams` deixou de existir;

- **as peças de cálculo que escreviam um uniforme a cada gravação** (item M5: a soma de prefixos, a ordenação, a
  compactação, a redução e a conversão da contagem em argumentos, todas sobre `FrameUniforms`): os argumentos quase
  nunca mudam de um quadro para o outro e eram reescritos em todo quadro. A peça passa a guardar o que escreveu em cada
  região e não reescreve a que recebe os mesmos valores; o que foi escrito vale enquanto o buffer for o mesmo. Com
  isso a ordenação da estrutura de raios deixou de escrever dois buffers por quadro numa cena parada. A comparação dos
  valores continua na CPU a cada gravação (é parâmetro de comando, não conteúdo de cena);

- **as transformações com função (`TransformFlow`), de 11 para 4**: o trecho e o tempo de cada grupo de função eram
  reescritos a cada quadro só por causa do tempo. O kernel lê `time.simulated` e o trecho é escrito quando os grupos
  mudam;
- **as tabelas do PBR (`PbrTablesFlow`)**: o "pendente / gravado" estava em dois campos soltos mexidos no preparo e na
  gravação. Passou a ser o estado do estágio (`pending`, `built`): outra textura ligada volta a `pending`; enviado o
  quadro que gravou a integração (`frameRecorded`), `built`;

- **os medidores de energia (`EnergyFlow`, `SoftEnergyFlow`)**: a gravidade, o avanço do quadro e as contagens eram
  reescritos a cada quadro. O avanço do quadro sai do relógio da cena nos kernels; a contagem da série para na
  profundidade (o kernel só pergunta se ela já tem a fatia anterior e a mais antiga) e deixa de mudar a cada quadro; o
  resto é escrito quando um evento marca. No portão: corpos moles 11 → 7;
- **a contagem de quadros da série das sondas (`ProbeFlow`; era o item M4 para elas)**: a CPU repassava 4 bytes por
  quadro, porque a contagem da série só existia na CPU. Os parâmetros levam agora o quadro do relógio da cena em que a
  série começou a contar, e o kernel faz `time.frame − base`; a CPU só reescreve a base quando a série quebra ou fica
  um quadro sem gravar. Os parâmetros da iluminação global saíram da lista dos buffers escritos por quadro (restam
  dois: o relógio e os parâmetros da apresentação). O número do portão subiu de 3 para 5: são a subtração e a
  comparação da base, por quadro, no lugar de uma escrita na GPU por quadro;

- **otimização do pós-processamento (`PostFlow`; não era dívida)**: os parâmetros da apresentação, os de cada efeito
  e o modo da resolução temporal eram escritos a cada quadro. Passam a ser comparados com o que foi escrito e só vão à
  GPU quando mudam (ou quando o buffer é outro). A forma de uso não mudou. Com isso, numa cena parada a CPU escreve por
  quadro só o relógio;

- **otimização da interface (`UIFlow`; não era dívida)**: os quads eram reenviados a cada quadro. O envio compara
  com o anterior e não escreve quando são os mesmos, no mesmo buffer. O achatamento da árvore continua rodando a cada
  quadro: evitar isso exigiria a árvore avisar quando muda (os elementos são objetos comuns que a aplicação altera
  direto), o que seria peça nova e mudaria a forma de uso. Não foi criada;

Uma lição desta leva: quem reage a "o dado de um recurso mudou" escuta `resourceReady` (recurso próprio enviado) ou
`poolWritten` (pool enviado), que saem antes do preparo do quadro. `resourceDirty` é sinal manual do app e o motor não
o emite — a escuta do antisserrilhado posta na câmera em `23041ac7` estava nele e foi corrigida aqui, com teste.

## D5. Antisserrilhado: cada algoritmo temporal tem o seu (fase própria)

Levantado em 2026-11-26 por leitura do código, a pedido do usuário ("Antialising está usando a solução gobal de
antialising? Registre como debitos em outra fase."). Não é corrigido na limpeza de CPU: é uma fase própria.

**O que usa a solução global** (`TemporalAntialiasing`: o modo — desligado, temporal, MSAA ou acumulação —, o
comprimento da sequência, o corte e as séries da imagem):

| Quem                                             | O que tira dela                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------- |
| `CameraFlow`                                     | O deslocamento da amostra dentro do pixel (Halton 2, 3) e o corte               |
| `ShadowMatrixFlow`                               | O comprimento da sequência (a rotação da penumbra e o deslocamento da grade)    |
| `PostFlow`                                       | A resolução temporal da imagem final (as séries do histórico e da profundidade) |
| `RefractionDenoiseFlow`, `RefractionMotionFlow`  | O filtro do sinal traçado da refração acompanha o modo                          |
| `SkyReactiveFlow`, `ParticleFlow`, `ForwardFlow` | O modo (os alvos, a máscara reativa, as amostras)                               |

**O que tem sequência de amostras e acúmulo no tempo próprios**, sem ler o modo, o comprimento da sequência nem o
corte da solução global:

| Algoritmo                         | A sequência                                                | O acúmulo                                                                       |
| --------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Névoa (`FroxelFlow`)              | Halton 2, 3, 5 pelo quadro do relógio                      | Histórico reprojetado com recorte pela vizinhança (`media_froxel_resolve.wgsl`) |
| Nuvens (`CloudFlow`)              | Matriz de Bayer pelo quadro do relógio                     | Reconstrução temporal própria (`cloud_reconstruct.wgsl`)                        |
| Iluminação global (`ProbeFlow`)   | Sementes e rotação pela contagem da série das sondas       | Histerese por sonda; nas sondas de tela, reprojeção e filtro à-trous            |
| Refração (`RefractionFlow`)       | Vez do representante por bloco 2 × 2                       | Reconstrução por bloco; depois o filtro do sinal traçado                        |
| Sombra de área (`AreaShadowFlow`) | Pixel do bloco 2 × 2 e deslocamento pelo quadro do relógio | Média no tempo e duas passadas à-trous                                          |
| Cáusticas (`CausticsFlow`)        | Semente pelo quadro do relógio                             | Média móvel no hash                                                             |

Consequências, por conferir uma a uma na fase própria: no modo de acumulação (a imagem parada que converge) esses
algoritmos não sincronizam a sequência com a da câmera; o corte de câmera (`Camera.cut()`) só chega a quem lê as
matrizes da câmera; e cada um reimplementa a reprojeção, a validade do histórico e o recorte. Só três usam as peças
comuns de `temporal.wgsl` (`temporal_cut` e as demais): as sondas de tela, a névoa e o filtro do sinal traçado.

## D6. Fase nova: antisserrilhado dos algoritmos temporais

Pedido do usuário em 2026-11-26: "Existe antialising para algorítmos temporais? Caso não registre uma nova fase para
implementar." Não existe uma peça comum. A imagem final passa pela resolução temporal do `PostFlow`, mas o resultado
de cada algoritmo temporal entra nela já acumulado pelo filtro dele, e nenhum recebe da solução global a sequência, o
corte nem a validade do histórico.

Escopo da fase (a especificar; não iniciada):

1. Uma sequência de amostras única por quadro, da solução global, para todos os algoritmos temporais (hoje seis
   fontes: três pelo relógio, uma pela série das sondas, uma por vez de bloco, a da câmera).
2. O corte de câmera e a troca de modo valendo para todos (a acumulação parada converge em todos; o corte recomeça
   todos).
3. A reprojeção, a validade do histórico e o recorte pela vizinhança numa peça só (`temporal.wgsl`), usada por todos.
4. O critério: cada algoritmo com a câmera e a luz em movimento contra a mesma cena parada e convergida, medido
   ampliado, como a spec 042 já faz para a refração.

Relação com a 042: os itens 10 e 11 do escopo dela (a imagem em movimento igual à parada; os orçamentos no perfil do
renderizador) tocam o mesmo problema só na refração.

## D7. Inventário dos algoritmos de antisserrilhado

Pedido do usuário em 2026-11-26: "Registre todos algorítmos de antialiasing no markdown." Levantado por leitura do
código (busca pelos nomes e pelos modos de `TemporalAntialiasing`); nada medido na placa para este inventário.

**O que o motor tem**

| Algoritmo                                 | Onde                                                                                             | O que cobre                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Temporal (TAA / TRAA)                     | Modo `temporal` de `TemporalAntialiasing` (o padrão); `PostFlow`                                 | A imagem final: amostra deslocada no pixel (Halton 2, 3), histórico reprojetado com rejeição |
| Acumulação                                | Modo `accumulate`                                                                                | Imagem parada: média de todos os quadros desde o último corte, sem rejeição                  |
| MSAA 4×                                   | Modo `msaa`                                                                                      | Só a borda da geometria desenhada                                                            |
| Cobertura por alfa (alpha to coverage)    | `ForwardFlow`, só no desenho de arame com MSAA                                                   | A borda das linhas                                                                           |
| Antisserrilhado especular                 | `bsdf_specular_aa`, `closure_specular_aa` (alarga a rugosidade pela variância da normal na tela) | O brilho especular que pisca em normais de alta frequência                                   |
| Filtragem de imagens (mips e anisotropia) | `SamplerShape`                                                                                   | Imagens aplicadas em superfície vistas de longe ou de raspão                                 |
| Filtros temporais por algoritmo           | Névoa, nuvens, iluminação global, refração, sombra de área, cáusticas                            | O resultado de cada um, cada qual com a sua sequência e o seu acúmulo (D5)                   |

**O que o motor não tem**

| Algoritmo                                                | Estado                                                                                          |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| FXAA                                                     | Sem código. Citado só num comentário (`PostProcessEffect.ts`) e na spec 011, que o remete à 014 |
| SMAA (e as variantes T2x, S2x, 4x)                       | Sem código nem menção                                                                           |
| MLAA, CMAA                                               | Sem código nem menção                                                                           |
| Superamostragem (SSAA) e escala de resolução             | Sem código: o quadro é sempre calculado na resolução do alvo                                    |
| Ampliação temporal (o equivalente de TSR / FSR 2 / DLSS) | Sem código                                                                                      |
| MSAA com outras contagens (2×, 8×) e MSAA + temporal     | Sem código: o MSAA é fixo em 4 amostras e exclui o modo temporal                                |
| Cobertura por alfa nos materiais com recorte             | Sem código: só o arame usa                                                                      |
| Peça comum para os algoritmos temporais                  | Não existe (D6)                                                                                 |

O MSAA e os filtros de borda por imagem (FXAA, SMAA, MLAA, CMAA) não alcançam o que é calculado por pixel fora do
desenho (refração traçada, névoa, nuvens, sombra de área): para esses só o caminho temporal serve, o que é o assunto
do D5 e do D6. Entram na fase do D6, a especificar: decidir quais dos ausentes o motor adota (um filtro de borda por
imagem para o modo sem histórico; a ampliação temporal) e conferir se a spec 014 já prevê o FXAA.

## D2. Código repetido sem reuso

**Regra**: o que já existe se reusa; capacidade nova só quando não há equivalente.

**O portão que existe** (`src/elements/__tests__/wgslSymbols.test.ts`) só acusa dois símbolos WGSL com o mesmo nome em
arquivos diferentes; duas funções iguais com nomes diferentes passam. **Falta**: um teste que compare o corpo das
funções.

| O que se repete                                             | Quantas vezes | Onde                                                                                                 | Situação                                        |
| ----------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| A codificação octaédrica de direção                         | 4             | `gi_common.wgsl`, `forward_reflection_request.wgsl`, `refraction_chain.wgsl`, `refraction_ends.wgsl` | **corrigido** (`1d6b3df3`): módulo `octahedral` |
| A amostragem em cone e a base ortonormal                    | 2             | `light_source.wgsl` (escritas em 2026-11-25) contra `sampling.wgsl` e `basis.wgsl`                   | **corrigido** (`1d6b3df3`)                      |
| O detector de mudança das luzes                             | 3             | a iluminação global, a refração, a sombra de área                                                    | **corrigido**: `LightState`                     |
| A função de fase de Henyey-Greenstein                       | 4             | `froxel_phase`, `gi_scatter_phase`, `refraction_phase_hg`, `cloud_hg`                                | 042 T061                                        |
| O laço "luz das fontes num ponto do meio"                   | 3             | `refraction_inscatter`/`refraction_fog_inscatter`, `gi_scatter_lights`, a injeção dos froxels        | 042 T063                                        |
| A regra de escolher entre muitas luzes                      | 4             | `ray_direct`, o meio da GI, o meio da refração, a névoa                                              | 042 T062                                        |
| A estrutura de páginas de "quanta luz chega aqui"           | 3             | a sombra dos opacos, a das nuvens, o mapa de luz da água                                             | 042 T085, T089, T090                            |
| O contador de quadros na CPU                                | 8             | ver D1, causa 1                                                                                      | D1                                              |
| A posição da câmera lida na CPU (limiar de refazer a malha) | 1             | `SurfaceFlow`                                                                                        | D1                                              |
| A detecção de mudança por texto                             | ~10           | ver D1, causa 2                                                                                      | D1                                              |
| A média do céu e do chão                                    | 2             | `sky_ambient.wgsl`, `cloud_ambient.wgsl`                                                             | aberta                                          |
| O integrando da atmosfera                                   | 3             | `sky_view`, `sky_aerial`, `scene/sky/points.ts`                                                      | aberta                                          |
| A soma do espalhamento dos volumes                          | 2             | `media_froxel_inject.wgsl`, `media/shaders.ts`                                                       | aberta                                          |
| `mediaLightTransmission` e `mediaVolumeVisibility` (iguais) | 2             | `media/shaders.ts:396-412`                                                                           | aberta                                          |
| O número de vagas por pixel da refração                     | 3             | `refraction_chain.wgsl`, `RefractionFlow.ts`, `refraction_ends.wgsl`                                 | 042 T068                                        |

## D3. Estado entre quadros fora da série temporal (constituição VII)

| O quê                                                           | Onde                                                    | Situação |
| --------------------------------------------------------------- | ------------------------------------------------------- | -------- |
| Os carimbos, os blocos e os fins de caminho da refração         | `RefractionFlow.ts` (buffers de trabalho sem `history`) | Feito    |
| Os alvos `radiance`, `albedo` e `noise` da refração             | `Refraction.ts:275-287`                                 | Feito    |
| O `hash` das cáusticas                                          | `Caustics.ts`                                           | 042 T050 |
| A cópia manual dos vértices anteriores                          | `MotionHistoryFlow.ts:87-119`                           | D1       |
| Contadores e valores anteriores em campos privados dos estágios | ver D1, causa 4                                         | D1       |

## D4. A verificação geral não era rodada antes de integrar

Em 2026-11-25 o `develop` tinha a verificação geral (`npm run ci`) quebrada: um erro de lint e três arquivos fora do
formato (da retomada da 011, PRs #58 e #59) e um teste de estrutura falhando (da 013). Corrigidos na 042 (`c4441342`,
`6abb2b22`, `2617bf0a`). O caso `glint` do smoke `refraction` também entrou falhando pelo #58 (`e05490e3`); corrigido
em `293b5511`. **Prática**: a verificação geral inteira antes de todo pedido de integração.

**Smoke dos pontos de extensão: a referência da esfera regravada** (2026-11-27). No `extensionPoints`, o caso
`surfaces` dava `sphere: estado 62b135d5 ≠ fixture a51e8b55`. A causa é o registro `81826739` (011, 2026-11-22): a
avaliação das superfícies passou pelo caminho com deslocamento (`surface_displaced_at`), que sem deslocamento dá o
mesmo ponto em valor, não bit a bit, e a referência não foi regravada na época. Os erros de raio e de normal da esfera
passam e o hash novo é estável. O smoke volta a passar inteiro.

**Smoke do descarte com um critério instável**: no `drawCulling`, o caso (c) (o desenho com o descarte mais barato que
sem, com 20 mil caixas escondidas) falhou em três execuções de 2026-11-26 no código registrado (0,73 a 2,6 ms contra
0,23 a 1,0 ms). Com o desenho convertido os dois lados ficam quase iguais (0,48 a 0,51 ms) e o caso ora passa, ora
falha por centésimos. Não expliquei a variação nem por que o descarte não fica mais barato nessa cena.

**Smoke da estrutura de raios com dois critérios de tempo no limite** (achado em 2026-11-26): no `rayScene`, a
hierarquia de cima com 10 mil instâncias mede de 0,26 a 0,34 ms contra o limite de 0,3 ms, e o reajuste de 1 milhão de
triângulos chegou a 1,005 ms contra 1 ms. Em 13 execuções seguidas, 6 reprovaram; com o código de antes da conversão da
estrutura de raios, 2 de 6 (0,315 e 0,318 ms). A variação é da medida, não da mudança; os limites não foram mexidos.

**Um teste de unidade estoura o prazo na bateria com cobertura** (2026-11-27): na `npm run ci`, o caso "a base da
torre de 10 km" de `src/elements/media/clouds/reference/__tests__/cloudWeather.test.ts` (a referência das nuvens na
CPU) passou do prazo de 120 s com os 319 arquivos rodando em paralelo e a cobertura ligada; sozinho, o arquivo inteiro
passa em 47 s. O resto da verificação passou (2492 de 2493 testes; lint sem erros, formatação, circulares, código
morto, tipos, cobertura de documentação, build).

**Dois critérios de tempo reprovam com a máquina há horas sob carga** (2026-11-27, 02h50): o `timing` do smoke `fog`
(1,50 a 1,64 ms contra 1,05) e o `presentCost` do `antialiasing` (0,334 ms contra 0,3). O da névoa dá o mesmo valor com
o código de um registro de ontem (`16412399`) em que passava, e o do antisserrilhado passou duas vezes hoje com o mesmo
código: é a medida que está mais lenta agora, não o código. Medir de novo com a máquina descansada antes de fechar a fase. Às 04h30 a máquina media cerca de duas vezes mais lento que de manhã (o `globalIllumination`
inteiro em 919 s contra 443 s) e reprovaram também o `cost` do `antialiasing` (2,18 ms contra 1,5) e, de novo, o
critério (c) do `drawCulling`. **Causa achada às 06h50**: uma instância do Chrome aberta
desde ~21h20 de 26/11 com abas do app (abertas por mim para conferir cenas) ficou viva a noite toda; o servidor do app
recarrega a página a cada edição de `src`, e a memória presa do sistema chegou a 22 GB, com 100 MB livres e 1,3 GB de
swap. Às 06h50 o `timing` da névoa dava 14,5 ms e o `refraction` inteiro levava 1937 s (332 s no começo). Nenhuma
medida de tempo desta madrugada vale; os erros contra a referência não dependem disso. Refazer as medidas de tempo com
essas abas fechadas.

**O smoke de materiais inteiro parou no relevo da galeria** (2026-11-27): rodado inteiro, o `materials` falhou em
382 s na família `relevo` da galeria com "o motor não ficou pronto no prazo" (pendentes: os kernels de avaliação das
superfícies com deslocamento ainda compilando). Rodado sozinho (`case=gallery&family=relevo`), passa em 63 s, pronto em
30 s. Não sei se o inteiro já falhava antes desta sessão; os casos anteriores ao relevo passaram. Repetiu às 05h40 (612 s): além dos kernels das superfícies, ficaram pendentes os
do acerto da luz rebatida (`ProbeFlow/gi:hit_shade`). As famílias da galeria depois do relevo não rodam quando ele
falha.

**O critério `cost` do smoke `antialiasing` oscila entre execuções** (2026-11-28, com a máquina descansada). O caso
desliga a refração, mas o reflexo traçado dos opacos lisos usa o mesmo traçado e fica ligado. Conforme a órbita da
câmera mostra ou não uma superfície lisa, o traçado vai de 0,7 ms a 12 ms: quando há reflexo, algum caminho atravessa
vidro até o teto de interfaces, e o estágio despacha as 17 rodadas (registrado pelas leituras das medidas: rodadas com
caminho vivo até a 16). O antisserrilhado sai então de −9 a +12 ms. Estável até `1ddb9f8f~1`; oscila desde a
conversão das medidas da refração para a tabela de transições (26/11), que passou a aplicar as medidas com mais
fidelidade. Desligar também o reflexo no caso deixa o traçado em zero, mas o quadro do modo temporal passa a 16 ms
contra 5,7 sem, sem passe que explique a diferença (a soma dos passes do temporal dá uns 3 ms): outro efeito, não
investigado. Dois pontos em aberto: o custo de 12 ms das rodadas quando um caminho só vai até o teto (cada rodada
despacha pela contagem de vivos, então o custo devia ser pequeno; não localizado) e o quadro de 16 ms sem traçado.

**O smoke da refração inteiro passa do prazo de 1100 s com a máquina lenta** (2026-11-27): com os doze casos novos da
042 (a fonte vista, as formas, a sombra em todo lugar: uns 150 s com a máquina descansada) o inteiro chega perto de
920 s; com ela 2,5 vezes mais lenta estourou no caso `ripple`, com tudo antes passando. Os casos de luz deviam ir para
um smoke próprio, o que pede levar a descrição de cena, a referência e a comparação por região de `refraction.ts` para
`support/`.

**Uma execução do smoke da refração sem resultado** (2026-11-27): rodando em sequência depois do `giNoise` (717 s),
o `refraction` passou de 11 minutos com o processo da página a mais de 600 % de CPU e terminou sem linha de sucesso nem
de falha (prazo de 1100 s). Rodado sozinho em seguida, com o mesmo código, passou em 332 s. Não capturei a saída da
execução que travou; não sei se foi o prazo ou a máquina. Se repetir, guardar a saída inteira.

**Smoke do campo dos fluidos volta a passar inteiro** (2026-11-27). Estava quebrado desde 22/11 e eram três
problemas, todos do smoke, achados por bisseção até o registro `dd9ff84c` (011, o reflexo traçado dos opacos):

- o caso `rays` lia o alvo do pedido da refração como 8 bytes por texel e o formato passou a `rgba32uint` (16): a cópia
  era rejeitada pela GPU e a medida dava zero. Corrigido; `rays` e `contact` passam;
- o caso `caustics` achava a borda da sombra da placa no cruzamento de um limiar fixo de 0,55, que cai no patamar plano
  da penumbra (0,545 a 0,555 em 22/11; 0,556 a 0,565 hoje): 1 % de diferença de nível deslocava a linha achada em
  vários pixels sem a borda mudar de lugar (as duas imagens diferem no máximo 1,1 % ali). O limiar passou a ser o do
  degrau mais íngreme da própria imagem (`edgeThreshold`); a ondulação mede 0,009 p contra o limite de 0,05 p;
- o caso `timing` cobrava da água o reflexo traçado dos opacos: ele liga com a estrutura de raios, que na cena só
  existe com a água, e custa ~6 ms nas paredes do tanque. O caso passou a medir com o reflexo desligado: 36,4 / 26,0 /
  24,8 ms contra 45 / 30 / 28, os valores de 22/11.

Ficam por investigar, vistos nesta análise: **o reflexo traçado custa ~6 ms em 1280 × 720 numa cena cujas paredes
quase não espelham** (o passe do pedido redesenha todos os opacos com lobo especular e o traçado sobe de 8 para 12 ms);
**uma linha pontilhada de pixels escuros no começo da sombra da placa no fundo** (um a cada ~4 pixels, ~2 % de
contraste, já presente em 22/11); e **uma linha em xadrez de um pixel na borda da água** (alternância de 2,4 % entre
vizinhos, que em 22/11 era de 1,2 %).

## D8. A arena para buffers escritos pela GPU

**Pedido do usuário (2026-11-28)**: "registre entre as pendências arena para aceitar buffers escritos pela GPU também".

**Hoje**: a arena de pools da C2 (spec 034, T060i; `pool_arena`) junta numa ligação só os pools que a CPU envia e que
os kernels só leem (`arena: true`). O estado que a GPU escreve — os buffers de trabalho dos estágios e os carimbos das
séries por páginas do canal 037 — fica cada um na sua ligação.

**Por que importa**: cada série por páginas acrescenta um buffer de carimbos a quem a lê. Com a refração em três séries
separadas (042 T047, decisão do usuário), o kernel do recálculo dos fins (`refraction_chain_relight_put_main`) fica em
10 ligações de storage e a continuação do caminho (`refraction_chain_follow_main`) em 9, medidos no Chrome 157
(2026-11-28): uma leitura a mais no recálculo não compila no navegador.

**O que falta**: estender a arena às regiões escritas pela GPU (leitura e escrita, os acessores gerados também para
gravar, o crescimento pela cópia na GPU como hoje) e aos carimbos das séries por páginas; depois, levar a ela os
carimbos das séries da refração, da GI e das nuvens. Peça de motor: desenhar e reportar ao usuário antes de criar.

**Feito em 2026-11-28 (`feat(motor)`, os carimbos):** a série declara `pages.arena` e os carimbos moram na região
`stamps:<série>` da arena da GPU; a refração liga as três séries por ela (a cena com o campo dos fluidos voltou a
compilar no Chrome). **Generalização pedida pelo usuário** ("Não ficou uma solução um pouco específica?"): o conteúdo
das páginas também na arena, quando o registro não usa atômicos.

**Avaliação posterior — os atômicos na arena** (o usuário: "Pode manter os atômicos fora por enquanto mais registre como
avaliação posterior os atômicos"): a arena é `array<u32>` e o WGSL não faz operações atômicas nele; o registro dos fins
da refração (o pedido da página, o contador dos nós, o bloco do recálculo) fica com o buffer próprio e só os carimbos
na arena. A avaliar: uma arena `array<atomic<u32>>` (os acessores por `atomicLoad`/`atomicStore`, o custo disso nos
leitores) ou uma variante atômica à parte. Pesa também o tamanho: a arena é uma ligação só, limitada por
`maxStorageBufferBindingSize`, e as páginas dos fins são dimensionadas para ocupar esse limite sozinhas.
