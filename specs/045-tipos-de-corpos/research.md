# Pesquisa: os tipos de corpos da física (045)

Data: 2026-12-11. Fonte: leitura do código (com arquivo e linha). Nada foi medido ainda; o que depende de medida está
marcado.

## Estado de partida (fatos do código)

**Roteamento.** O corpo vai para o estágio pelo nome do esquema das partículas (`schema.name` → `Flow.bodyType`); um
estágio por pool. `FluidBody` e `SoftBody` escolhem o esquema por `algorithm`.

**Material.**

- Fluidos e sólidos MPM: `ParticlePhysics`, singleton da cena. Os estágios copiam os valores para os seus parâmetros
  (um uniforme por iteração). A massa da partícula é uma só (ρ₀s³). O `material_id` do MPM é por pool.
- Não há registro por corpo na GPU para fluidos nem para o sólido MPM, e nenhuma partícula sabe a que corpo pertence.
- Corpo mole XPBD: massa por partícula (`pos.w` = 1/m) e complacência por aresta. `restitution` e `damping` fixos no
  código (0,2 e 0,05); nenhum programa lê `restitution` (o contato passa 0).
- FEM: μ e λ por elemento (`FEMElement`), dados por corpo. Os parâmetros `mu`, `lambda`, `alpha_*`, `restitution`,
  `solve_iters` do uniforme são gravados e não lidos.
- Rígido: `mat_props` por corpo (restituição, atrito, amortecimentos) e resistência ao rolamento. Defeitos: o atrito
  lê só o corpo A; o amortecimento é aplicado duas vezes (por corpo no predict, global no commit).

**Campos livres por partícula**: `block.w` (inteiro) está livre em todos os esquemas de partícula.

**Registros por corpo que existem**: `SoftBodyRange` (XPBD e FEM, 8 inteiros, sem folga), `FEMBody` (uma folga),
`LCPSchema` (rígido). Pools paralelos no mesmo slot são um mecanismo pronto (energia e reação do rígido, trabalho dos
fluidos).

**Fases repetidas entre solvers.**

| Fase                        | Situação                                                                                            |
| --------------------------- | --------------------------------------------------------------------------------------------------- |
| mudança para a âncora (044) | cinco programas de 15 linhas (`sph/pbf/mpm/xpbd/fem_rebase`), diferem em nomes; no rígido, embutida |
| predição (XPBD e FEM)       | quase idênticos (`predict.wgsl`, `fem_predict.wgsl`)                                                |
| velocidade (XPBD e FEM)     | mesma estrutura, amortecimento com unidades diferentes (por segundo num, por subpasso no outro)     |
| colisão (XPBD e FEM)        | idênticos fora os nomes                                                                             |
| campos de força             | já é um módulo só (`field_accel_ready`)                                                             |
| busca de vizinhos           | já é uma classe só; o PBF importa os recursos do SPH                                                |
| lógica de CPU do passo      | `stepLimit`, `syncColliders`, parâmetros sujos: copiados em cada estágio                            |

O esquema dos nós do FEM tem o mesmo layout do XPBD e o FEM já usa o tipo WGSL do XPBD.

**Energia**: série no canal temporal para o rígido (`EnergyFlow`) e para o corpo mole XPBD, FEM e MPM
(`SoftEnergyFlow`, com a fonte por algoritmo ligada por ponto de extensão). Fluidos não têm.

**Sono, cinemático, estático**: só o rígido dorme. Massa zero é "fixo" (no rígido e nas partículas XPBD e FEM); não há
corpo movido à mão por velocidade ou pose. Fluidos: nada.

**Modelos**: XPBD só distância (sem flexão, volume, forma); coloração de arestas na CPU na criação (teto de 15
cores). FEM: tetraedro linear, Neo-Hookean estável como duas restrições. MPM: elástico Neo-Hookean e fluido
fracamente compressível; sem plasticidade, neve, areia ou ruptura. Rígido: inércia diagonal, centro de massa na
origem, sem composição; juntas esférica, dobradiça, fixa e deslizante com limites e motor.

## Decisões

### R1 — Tipos de corpo como classes de autoria; o solver como opção

**Decisão**: o autor cria pelo tipo: `RigidBody` (qualquer forma da 046, composição, densidade), `ArticulatedBody`,
`Cloth` (tecido e casca), `Rod` (haste e corda), `SoftBody` (volume deformável), `GranularBody`, `FluidBody`
(líquido). O gás é da 047. Cada classe traduz o vocabulário do tipo para o esquema do solver; a opção `solver`
substitui `algorithm` (que fica como sinônimo aceito). O caminho cru (esquema e dados) continua.

| Tipo                     | Solver padrão | Outros        |
| ------------------------ | ------------- | ------------- |
| rígido, articulado       | LCP           | —             |
| tecido, casca, haste     | XPBD          | —             |
| volume elástico          | FEM           | XPBD, MPM     |
| volume plástico, ruptura | MPM           | FEM (ruptura) |
| granular                 | MPM           | —             |
| líquido                  | PBF           | SPH, MPM      |

**Por quê**: vocabulário de domínio na borda (princípio II); o roteamento por esquema não muda.

**A medir**: o padrão do líquido (PBF contra SPH) nas cenas existentes; hoje o autor sempre escolhe.

### R2 — O material mecânico é um Resource, referido pelo corpo

**Decisão**: `MechanicalMaterial`, em pool, com as propriedades em unidades físicas: densidade, módulo de Young e
Poisson, atrito (estático e dinâmico), restituição, resistência ao rolamento, amortecimento linear e angular (por
segundo), viscosidade, tensão superficial e ângulo de contato, limite de escoamento e endurecimento, limite de
ruptura, ângulo de atrito interno e coesão. O corpo aponta para um material (um padrão documentado se ausente).
`ParticlePhysics` fica só com o que é do domínio numérico (espaçamento, caixa, âncora, velocidade do som) e, por
compatibilidade, cria o material padrão dos corpos que não declararem um.

**Como chega à GPU**: um registro por corpo (`BodyRecord`: faixa de partículas, slot do material, marcas de sono e
de cinemático) num pool no slot do corpo, para todo corpo de partículas — generaliza `SoftBodyRange` e `FEMBody`. A
partícula leva o índice do corpo em `block.w`, que está livre em todos os esquemas. Os programas leem o material por
`material_of(body_of(i))`.

**Por quê**: dois corpos de materiais diferentes no mesmo pool sem mudar o layout das partículas nem acrescentar
ligações por partícula.

**Consequência nos solvers**: SPH com densidades diferentes pede a formulação por densidade de número (Solenthaler e
Pajarola 2008) na interface; PBF pondera a restrição pela massa; MPM já soma massa por partícula. O espaçamento
continua um por domínio.

### R3 — Combinação no contato

**Decisão**: atrito e restituição do par combinados dos dois materiais (média geométrica no atrito, máximo na
restituição; a regra é declarável no material). Vale em todo solver. Corrige o atrito lido só do corpo A.

### R4 — Fases iguais viram uma, por slot

**Decisão**:

- **Mudança para a âncora**: um programa só, escrito contra o slot `bodies`, com os campos a mover dados por um ponto
  de extensão ligado por esquema (o molde de `soft_energy_source`).
- **XPBD e FEM**: predição, colisão e velocidade passam a ser os mesmos módulos (o layout dos nós já é o mesmo). O
  amortecimento passa a uma unidade só (por segundo), vinda do material.
- **Parte de CPU do passo** (limite de passos, parâmetros por iteração, sincronização): um `WorkPart` comum.
- **Sono, cinemático, energia**: fases novas já nascem comuns (R6, R7).

A colisão comum é da 046.

### R5 — O que cria energia sai

**Decisão**: o amortecimento duplo do rígido é removido (um só, do material, exponencial). A correção de penetração
sem energia é a R10 da 046. O grampo de velocidade do XPBD (30 m/s) deixa de ser silencioso: vira limite declarado
com contador.

### R6 — Sono, cinemático e estático para todo corpo

**Decisão**: as marcas ficam no `BodyRecord` (partículas) e no registro do rígido. Sono por corpo: energia cinética
por massa abaixo do limiar durante o tempo de sono, medida pela fase de energia; o corpo dormindo não roda as fases do
solver (a faixa dele sai do disparo por compactação). Acorda por contato (ilhas da 046), por força ou por edição.
Cinemático: a pose ou a velocidade vem do autor (o `Transform` da entidade ou uma função); o solver o trata como
massa infinita com velocidade. O estado de sono passa pelo canal temporal.

**A medir**: o custo de compactar faixas acordadas contra testar a marca por partícula.

**Medido (T046, 2026-12-13)** — 64 panos de XPBD de 1 024 partículas (o tempo de GPU do estágio, mediana de 80
quadros): todos acordados, caindo, 2,65 ms; metade pousada e dormindo, com a porta por partícula e por grupo, 2,09 ms;
a mesma metade fora da cena (o teto do que tirar a faixa do disparo daria, sem o custo da compactação), 1,94 ms. Nas
restrições, que rodam um grupo por corpo, a porta empata com o teto (o grupo do corpo que dorme sai na hora: 1,05 ms nos
dois); nos programas por partícula sobra a leitura da marca (0,15 ms no total, 6 % do estágio). Com todos acordados a
porta não pesa: 2,65 ms contra 2,63 a 2,69 na versão sem ela. **Escolha**: a porta (a marca do canal `BodySleep` lida
por partícula e por grupo). A compactação ganharia no máximo os 0,15 ms com metade dormindo, menos o passe dela, que
rodaria também com todos acordados. Duas lições da medida: a porta não pode regravar nada (a primeira versão regravava a
predição e a velocidade a cada subpasso e ganhava só 0,36 ms), e o contato com os sólidos também precisa dela.

**Como ficou (T047, T048)**: o estado no canal temporal `BodySleep` (o tempo parado, se dorme, o último pedido
atendido), no slot do registro; o estágio `BodySleepFlow` depois dos solvers (limpa a marca de movimento, marca por pool
quem passa de 5 cm/s, decide por registro; os solvers leem com um quadro de atraso, sem dependência de ordem). O pedido
do autor (`wake()`/`sleep()`) é um recurso à parte (`BodySleepControl`), da CPU, referido pelo registro: o corpo é da
GPU depois da inserção, e uma mudança no dado dele seria ignorada. Acorda pela força (um campo de força que entra, sai
ou muda) e pela edição do material. Dorme só o corpo mole (`BODY_FLAG.sleeps`): o fluido toca tudo em volta, e sem
acordar pelo contato (T096) o corpo que boia nele afundaria no fluido parado — os programas do fluido já têm a porta.
O rígido (2026-12-13): registro de corpo, `wake()`/`sleep()` e a fatia do canal; a ilha da 046 decide a cada passo
(o tempo parado no pool do corpo, com o limiar e o tempo dos corpos de partículas, e o pedido do autor), porque a
decisão do estágio do sono, uma vez por quadro, faria a trajetória depender da taxa de quadros; o estágio copia o
estado para o canal (`BODY_FLAG.rigid`).

### R7 — Energia para todo corpo

**Decisão**: os fluidos e o granular ganham a série (cinética, potencial; a de pressão no fluido), pela mesma
`SoftEnergyFlow` com uma fonte por solver no ponto de extensão que já existe. O formato da série é o mesmo para todos.

### R8 — Mecânicas novas

| Mecânica        | Onde              | Método                                                                                                                                                                                                            |
| --------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| flexão          | XPBD              | restrição de flexão entre triângulos vizinhos (ângulo diedro), colorida com as arestas                                                                                                                            |
| haste e corda   | XPBD              | distância mais flexão ao longo da cadeia; torção por haste de Cosserat                                                                                                                                            |
| volume no XPBD  | XPBD              | restrição de volume por tetraedro (dá o `SoftBody` em XPBD sem FEM)                                                                                                                                               |
| plasticidade    | MPM e FEM         | retorno ao limite de escoamento no gradiente de deformação (von Mises); neve (Stomakhin 2013)                                                                                                                     |
| granular        | MPM               | Drucker-Prager com o ângulo de atrito interno (Klár 2016)                                                                                                                                                         |
| ruptura         | XPBD, FEM, rígido | a ligação ou o elemento que passa do limite é desligado; os pedaços são rotulados pelo componente conexo (a mesma fase das ilhas da 046) e passam a corpos; rígido: composição pré-partida com juntas que quebram |
| articulado      | LCP               | o conjunto de rígidos e juntas declarado como um corpo; as juntas no solve por cores da 046                                                                                                                       |
| rígido composto | LCP               | várias formas; massa, centro e inércia calculados na criação da densidade e das formas, no referencial principal (a inércia continua diagonal na GPU)                                                             |

A coloração das restrições novas usa o `GraphColorer` da GPU (hoje só num smoke) no lugar da coloração na CPU, que
tem teto de 15 cores e roda na criação.

**A medir**: o passo estável do MPM com plasticidade; o custo da ruptura (re-rotular) por evento.

**Medido (T084, 2026-12-14)** — o passo estável do MPM com plasticidade (`mechanics`, caso `passo`): o bloco de von
Mises (E = 200 kPa, σy = 10 kPa), o monte de areia (Klár, φ = 35°) e o bloco de neve (Stomakhin) soltos de 12 cm, 10 s,
grãos de 1 cm. Achados no caminho, todos corrigidos:

- o passo do MPM saía só do domínio (`ParticlePhysics`: E = 50 kPa, c = 10 m/s) e ignorava o material de cada corpo —
  um corpo mais rígido que o domínio passava do passo. Agora vale o menor entre o do domínio e o de cada material
  presente (0,3 dx / √((λ+2μ)/ρ); `mpmStableDtOf`);
- a neve endurece por e^{ξ(1 − Jp)} sem teto: no bloco solto chegou a 7,5×, com a onda elástica 2,75× a do passo (o CFL
  efetivo a 0,82). O endurecimento ganhou teto de 20× (a neve a 70 % do volume com ξ = 10;
  `MPM_SNOW_HARDENING_MAX`) e o passo da neve conta com ele;
- a grade somava as parcelas em ponto fixo de escala fixa (1e7) truncando para o zero: com grãos leves (0,3 g, de 5 mm)
  cada parcela tinha poucas unidades, e o truncamento de 27 parcelas por nó a cada subpasso freava a grade com a ordem da
  gravidade (a coluna de areia ficava em pé). Agora arredonda, e a escala é 1,25e6 / (a maior massa de partícula): a
  mesma resolução de velocidade e a mesma folga (~200 m/s por nó) em qualquer espaçamento — no domínio padrão, 1e7.

**Critério**: com o passo do motor, a soma das energias com a dissipada pela plasticidade, lida a cada 2 quadros no
primeiro segundo e a cada 0,5 s até 10 s, nunca sobe mais que 0,03 % da queda (as perdas são da grade e do contato);
nenhuma partícula sai do domínio nem vira não finita; a neve endureceu até 7,1×, dentro do teto. O passo de hoje, com os
materiais presentes, serve: os subpassos padrão não sobem além do que o material pede.

**Medido (T093, 2026-12-14)** — o custo de refazer os pedaços (`mechanics`, caso `custoruptura`; o tempo de GPU do passe
dos pedaços, por quadro, no M4): a barra frágil de 117 nós partida em 8 pedaços, 0,05 ms (0,3 % do quadro de 60 Hz)
no quadro que refaz os pedaços e 0,006 ms nos que só contam as ligações rompidas; a placa de 1250 nós e 3456
tetraedros que estilhaça num apoio (64 pedaços, o teto), 1,48 ms (8,9 %) no pior quadro e 0,30 ms na mediana enquanto
ainda parte. **Critério**: nenhum evento passa do quadro — a rotulagem não precisa ser fatiada entre quadros. A
rotulagem é a das ilhas da 046 (`component_label.wgsl`, comum aos dois), num grupo de trabalho por corpo.

**Plasticidade (T081–T083)** — a lei por material: von Mises e Drucker-Prager sobre a deformação de Hencky, a neve pelos
valores singulares presos (o corotacional endurecido). O cone de Drucker-Prager é casado com Mohr-Coulomb em
deformação plana (B = tan φ / √(9 + 12 tan² φ)): o cone externo de Klár (o da compressão triaxial) deixa o talude 7° a
9° acima do atrito declarado (medido com φ = 20°, 30°, 40°). Com a correção de volume de Klár (§7.3), o monte para; o
grão que ainda cede mais que 50 %/s mantém o corpo acordado (sem isso o sono, só pela velocidade, prendia o monte no
meio do desmoronamento). O ângulo do monte, contra o talude de Coulomb: 21,6°, 31,3° e 37,3° para 20°, 30° e 40°
(grãos de 5 mm). No FEM, o retorno roda no fim de cada passo sobre as posições resolvidas (no meio dos subpassos o
XPBD ainda não convergiu) e move a forma de repouso do elemento.

### R9 — Limpeza

Saem os parâmetros gravados e nunca lidos (FEM: `mu`, `lambda`, `alpha_*`, `restitution`, `solve_iters`; XPBD:
`shape_stiffness`, `collision_radius`, `collider_count`, `restitution`). O comentário velho sobre a energia do FEM é
corrigido.

## O que do legado não volta

O corpo rígido por posição (PBD). Os corpos deformáveis por posição são o XPBD.

## R6b — O corpo cinemático e o estático (T049, 2026-12-13)

**Decisão**: o autor dá a pose em que o corpo chega no fim do quadro (`moveTo(posição, rotação)`), num recurso à parte
da CPU (`KinematicControl`, a pose em duas partes: bloco e local), enviado quando muda e referido pelo registro do
corpo — o mesmo molde do pedido do sono (o corpo é da GPU depois da inserção). O solver tira dela a velocidade do
passo: no rígido, a predição do passo calcula a velocidade linear e angular que leva a pose ao alvo no tempo que falta
do quadro, e o corpo anda com ela nos subpassos, com massa zero no solve; nos contatos ele é sempre o lado B (só o
dinâmico gera par), com a velocidade dele no par. No corpo mole (XPBD e FEM), cada partícula guarda a posição dela no
corpo, em volta do centro da criação (`KinematicLocal`, um slot por partícula só nos cinemáticos, o primeiro no
registro), e a predição comum leva a partícula até a pose do alvo em passos iguais.

**Por quê o alvo, não a velocidade**: a pose não acumula erro (o corpo chega exatamente aonde o autor mandou, medido:
0,000 mm no cubo mole girado e levado; 1 m exato na plataforma rígida), e a velocidade do passo sai dela — o contato a
vê igual. O `Transform` da entidade não serve de fonte: no rígido ele é publicado pelo solver (a GPU é dona dele).

**O estático**: massa zero no rígido e no corpo mole (não entram nas fases que movem); no fluido e no MPM, a porta do
sono que os solvers já têm, pela marca de fixo no registro, lida junto com o canal do sono (exata desde o primeiro
quadro: o canal tem um quadro de atraso, a marca não). O fluido estático são partículas de contorno: o resto do fluido
as sente.

**Fora, por desenho**: o fluido e o MPM cinemáticos (erro na criação). Um fluido movido à mão não tem sentido físico, e
o MPM teria de impor a velocidade na grade (condição de contorno por nó); o que se move à mão dentro deles é um rígido
ou um corpo mole cinemático, que eles já sentem.
