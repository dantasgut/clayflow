# Implementation Plan: Desenho e simulação relativos à câmera, profundidade invertida e várias vistas

**Branch**: `feature/044-relativo-a-camera` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/044-relativo-a-camera/spec.md`

## Summary

Toda posição passa a ter duas partes: um bloco inteiro de 1024 m e a posição local em `f32`. A aplicação continua a
escrever números do JS; a divisão é feita no empacotamento, só quando o dado muda. O `TransformFlow` compõe as matrizes
de mundo já relativas à câmera, pela diferença exata de blocos, e a câmera publica o seu deslocamento exato entre
quadros para quem compara com o quadro anterior. Não há salto de origem.

A física simula presa a um bloco por corpo rígido ou por domínio. O que depende da coordenada absoluta (o céu, as
nuvens, o ruído, a luz rebatida, as páginas da sombra) recebe os índices calculados na GPU por aritmética inteira sobre o
bloco e por âncoras de bloco perto da câmera (R4 revisto: a dupla precisão emulada saiu). A profundidade passa a `depth32float` invertida, com o longe infinito.

Sobre essa base, as várias vistas: a `Vista` como Resource, os estágios que dependem dela instanciados por vista, os
recursos de estado entre quadros por vista, um atlas de páginas de sombra para todas e a malha adaptativa refinada pelo
que qualquer vista pede.

## Technical Context

**Language/Version**: TypeScript 5.9 (strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), ESM; WGSL

**Primary Dependencies**: WebGPU; nenhuma dependência nova de runtime

**Storage**: N/A; fixtures de imagem e trajetória dos smokes (regravadas só com diferença explicada)

**Testing**: Vitest 4 para a divisão em bloco e local, a diferença exata contra a referência em 64 bits, o empacotamento
do `Transform` e das luzes, a `Vista` e a instanciação por vista no grafo, e a projeção invertida e infinita. Smokes de
navegador: os novos `farOrigin` e `views`, e os existentes perto da origem. Na iteração só os casos do que cada fase
toca; a bateria completa no fechamento.

**Target Platform**: Chrome/Edge com WebGPU; piso Apple M4 (`apple-metal-3`, 10 buffers de storage por estágio); nada
específico de fabricante

**Project Type**: biblioteca (engine)

**Performance Goals**: com uma vista, o tempo de GPU por quadro e o de CPU da gravação iguais aos da partida, dentro da
variação; nada novo na CPU por quadro; a memória do `Transform` cresce 16 bytes por objeto (o bloco)

**Constraints**: Resource + evento + Flow, sem helpers, sem `core.create` em Flow; estado entre quadros só pelo canal
temporal (Princípio VII); nenhuma ligação de GPU a mais nos estágios que já estão no limite (o bloco vai dentro de
structs existentes); produção não importa `reference/`; não mudar o que os estágios calculam além do referencial e da
vista; a física da água só muda de referencial

**Scale/Scope**: cerca de 120 programas WGSL que tocam posição no mundo e 56 que leem a câmera; o `Transform`, o
`TransformFlow`, a `Camera` e o `CameraFlow`; as luzes, os emissores e os colisores; os solvers e as grades; o céu, as
nuvens, os nós de ruído, a luz rebatida e as sombras; os alvos de profundidade e os 13 programas que reconstroem posição;
a C2 para as vistas

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

| Princípio                         | Situação                                                                                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Camadas                        | O bloco no schema (C3), a composição no `TransformFlow` (C3), a vista na C2. Nenhum acesso novo à C1 fora do formato de profundidade.         |
| II. Fachada de autoria            | Sem API nova para posição: o autor continua a escrever números. A `Vista` é a única peça nova de autoria.                                     |
| III. Resource como contrato único | A `Vista` é Resource; os recursos por vista são descritores do mesmo Resource.                                                                 |
| IV. Ordem por dependência         | As vistas entram no grafo da 043 por dado, não por ordem.                                                                                      |
| V. Testes                         | A conta exata tem teste de unidade contra 64 bits; os smokes `farOrigin` e `views` pelo caminho de autoria.                                    |
| VI. Documentação                  | O guia do `Transform`, da câmera e das vistas; a convenção de profundidade.                                                                    |
| VII. Série temporal               | O quadro anterior continua na série; nada é copiado nem reprojetado. Os recursos por vista têm séries próprias.                               |

Sem violações. Revisto depois do desenho: as contas dos índices absolutos (R4 revisto) rodam na GPU, não são trabalho
da CPU.

## Project Structure

### Documentation (this feature)

```text
specs/044-relativo-a-camera/
├── spec.md
├── plan.md              # este arquivo
├── research.md          # R1–R10
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── posicao-relativa.md   # o bloco, a diferença exata, o que cada leitor recebe
│   └── vistas.md             # a Vista e a instanciação por vista
├── checkpoints.md
├── checklists/
└── tasks.md             # /speckit-tasks
```

### Source Code (repository root)

```text
src/elements/scene/
├── Transform.ts, Camera.ts, Light.ts          # o bloco nos schemas; a divisão no empacotamento
├── flows/TransformFlow.ts, CameraFlow.ts      # a composição relativa; o deslocamento da câmera
└── wgsl/ (transform_*, camera_*)              # a diferença exata
src/scene/descriptors/StructSchema.ts          # a divisão em bloco e local de um campo de posição
src/elements/gpu/wgsl/math/position_block.wgsl # a posição em duas partes (WGSL)
src/elements/physics/**                        # o bloco por corpo e a âncora por domínio
src/elements/{sky,clouds,gi,shadow,raytrace,refraction,particles}/**   # os leitores
src/elements/nodes/**                          # world_position e o ruído pelo índice inteiro
src/presentation/flows/ForwardFlow.ts, ParticleFlow.ts, Refraction*Flow.ts, FrameTargets.ts   # a profundidade
src/core/gpu/                                  # o formato e a limpeza da profundidade
src/scene/flows/, src/scene/systems/flowBinding/   # a vista no grafo e a instanciação por vista
src/__smokes__/farOrigin.*, views.*            # os smokes novos
```

**Structure Decision**: tudo nos módulos existentes. Peças novas: o campo `block`, as funções WGSL da posição em duas
partes, o Resource `Vista` e os dois arquivos de smoke.

## Fases

Cada fase termina com um ponto de controle (registro, entrada em `checkpoints.md`, envio do ramo).

| Fase | O que entrega                                                                                                                                                                     | Histórias |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| 1    | A referência: a cópia da partida, as medidas de GPU, CPU e memória no bench; o esqueleto dos smokes `farOrigin` com os casos falhando hoje (o tremor e a briga medidos).          | —         |
| 2    | A profundidade invertida e o longe infinito, em todos os alvos e leitores; os smokes do desenho, do recorte, do céu e da névoa perto da origem.                                   | 2         |
| 3    | A base: o bloco nos schemas e a divisão no empacotamento; as funções WGSL; a diferença exata medida contra 64 bits no adaptador (R4 revisto).                                 | 1         |
| 4    | A composição relativa: `TransformFlow`, a câmera, o deslocamento, as luzes, e os leitores do desenho, da reconstrução e dos vetores de movimento.                                 | 1, 4      |
| 5    | Os leitores restantes: raios, refração, partículas, névoa, sombra de área, pós.                                                                                                  | 1         |
| 6    | O que depende da coordenada absoluta: o céu, as nuvens, o ruído dos materiais, a luz rebatida e o cache, as páginas da sombra, o viés dos raios.                                | 5         |
| 7    | A simulação: o bloco por corpo rígido, a âncora por domínio, o hash e as grades, as consultas.                                                                                    | 3         |
| 8    | Os smokes `farOrigin` completos (imagem, trajetória, travessia de bloco, profundidade).                                                                                          | 1–5       |
| 9    | As vistas: o ponto de controle do desenho (R8) contra o código; a `Vista`, a instanciação, os recursos por vista, o atlas da sombra, a malha; o smoke `views`.                   | 6         |
| 10   | O grafo exportado com as vistas.                                                                                                                                                  | 7         |
| 11   | A documentação; a bateria completa de smokes; as medidas contra as da fase 1; os portões.                                                                                         | —         |

A fase 2 não depende da 3. A 4 depende da 3; as 5, 6 e 7 dependem da 4 e não umas das outras; a 8 fecha as histórias
de 1 a 5; a 9 depende da 4; a 10 da 9; a 11 fecha.

## Complexity Tracking

| Ponto                                           | Por que é preciso                                                                                     | Alternativa mais simples recusada porque                                                       |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Âncoras de bloco perto da câmera (R4 revisto)   | A sombra gira a posição; as páginas e as células da luz rebatida precisam de números pequenos         | Na CPU é trabalho por quadro (proibido); a dupla precisão emulada depende da ordem das contas, que o compilador não garante |
| Instanciação por vista dos 28 estágios (R8)     | Cada vista tem estado entre quadros próprio                                                           | Recursos únicos misturam os históricos das vistas                                              |
