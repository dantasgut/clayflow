# Implementation Plan: Os tipos de corpos da física

**Branch**: `feature/045-tipos-de-corpos` | **Date**: 2026-12-11 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/045-tipos-de-corpos/spec.md`

## Summary

O autor passa a declarar o que o corpo é e de que material é feito; o motor traduz para o solver. As peças:

1. O material mecânico como Resource em pool, referido pelo corpo; um registro por corpo na GPU e o índice do corpo
   em cada partícula (num campo que já está livre).
2. Classes de autoria por tipo (tecido, haste, granular, articulado) ao lado das três de hoje; `solver` como opção.
3. As fases iguais entre solvers reduzidas a uma (mudança para a âncora; predição, colisão e velocidade do XPBD e do
   FEM; a parte de CPU do passo).
4. Sono, cinemático, estático e série de energia para todo corpo.
5. As mecânicas que faltam: flexão, haste, volume no XPBD, plasticidade, granular, ruptura, articulado, rígido
   composto.
6. O que cria energia ou está morto sai (amortecimento duplo, parâmetros não lidos).

Decisões em [research.md](research.md).

## Technical Context

**Language/Version**: TypeScript 5.9 (strict), ESM; WGSL

**Primary Dependencies**: WebGPU; nenhuma dependência nova

**Storage**: N/A; fixtures dos smokes

**Testing**: Vitest (material, tradução dos tipos, massa e inércia contra referência, composição dos módulos); smokes
`bodyTypes`, `materials2`, `mechanics`, `energy` e os existentes

**Target Platform**: Chrome/Edge com WebGPU; piso Apple M4

**Project Type**: biblioteca (engine)

**Performance Goals**: o custo por quadro das cenas existentes não sobe (a leitura do material por corpo é uma
indireção por partícula: medir); o das mecânicas novas publicado como fração do quadro

**Constraints**: as mesmas da 046; cada solver no seu estágio; o caminho cru preservado; nenhuma ligação de
armazenamento a mais por partícula

**Scale/Scope**: 6 solvers, 7 esquemas de partícula, 5 programas de mudança para a âncora, 6 pares de programas
XPBD/FEM, 4 classes novas de autoria, 8 mecânicas

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

| Princípio                         | Situação                                                                                                               |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| I. Camadas                        | Tudo em `elements/physics` (C3).                                                                                       |
| II. Vocabulário na borda          | É o centro da spec: tipos e material em unidades físicas; esquemas e solvers no núcleo.                                |
| III. Resource como contrato único | `MechanicalMaterial` e `BodyRecord` são Resources em pool.                                                             |
| IV. ECS e Flows                   | Nenhum solver novo fora do molde; as mecânicas entram nos estágios dos solvers ou como estágio próprio no mesmo molde. |
| V. Testes                         | Casos contra referência analítica; smokes pelo caminho de autoria.                                                     |
| VI. Documentação                  | `physics_flows.md` com a tabela de tipos, solvers e propriedades; os guias por solver atualizados.                     |
| VII. Série temporal               | Sono e energia pelo canal temporal.                                                                                    |

Sem violações. Sem mudança de arquitetura.

## Project Structure

### Documentation (this feature)

```text
specs/045-tipos-de-corpos/
├── plan.md  research.md  data-model.md  quickstart.md
├── contracts/corpos.md
├── checkpoints.md
└── tasks.md
```

### Source Code (repository root)

```text
src/elements/physics/
├── material/             # MechanicalMaterial, o módulo WGSL body_material
├── bodies/               # Cloth, Rod, GranularBody, ArticulatedBody; RigidBody, SoftBody, FluidBody ampliados; BodyRecord
├── constraints/          # flexão, volume, torção
├── flows/                # os solvers adotam as fases comuns; partes de CPU num WorkPart
├── energy/               # fontes de energia dos fluidos e do granular
└── ParticlePhysics.ts    # só o domínio numérico
src/elements/gpu/wgsl/
├── math/                 # body_material.wgsl, mpm_material.wgsl com plasticidade e Drucker-Prager
└── kernels/              # particle_rebase (um), position_predict/velocity (comuns), bending, body_sleep
```

**Structure Decision**: nenhuma pasta nova além de `physics/material`.

## Fases

| Fase | O que entrega                                                                                                                                           | Como se confere                                             |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| A    | `MechanicalMaterial`, `BodyRecord`, índice do corpo na partícula; os solvers leem o material por corpo; `ParticlePhysics` reduzido, com compatibilidade | smokes com as mesmas referências; `materials2`: água e óleo |
| B    | Fases comuns: mudança para a âncora; predição, colisão e velocidade do XPBD e do FEM; `WorkPart` do passo; limpeza dos parâmetros mortos                | mesmas referências; inventário de programas                 |
| C    | Combinação no contato; amortecimento único; restituição e atrito valendo em todo solver                                                                 | quique por restituição nos três tipos                       |
| D    | Sono, cinemático, estático e energia para todo corpo                                                                                                    | `energy` ampliado; corpo dormindo sem custo                 |
| E    | Classes de autoria por tipo e `solver` como opção; rígido composto com massa e inércia pela densidade                                                   | `bodyTypes`                                                 |
| F    | Flexão, haste, volume no XPBD; coloração na GPU                                                                                                         | viga em balanço; tecido dobrando                            |
| G    | Plasticidade e granular no MPM; plasticidade no FEM                                                                                                     | ângulo de repouso; deformação permanente                    |
| H    | Ruptura; articulado                                                                                                                                     | barra que parte; boneco articulado                          |
| I    | Guias; inventário (SC-006); portões completos                                                                                                           | portões do servidor                                         |

Dependências: a fase C pede o `Contact` da 046 (fase D de lá); a ruptura e o sono por contato pedem as ilhas da 046
(fase E de lá). As fases A e B não dependem da 046.

## Complexity Tracking

| Ponto                                       | Por que é necessário                         | Alternativa mais simples rejeitada                                      |
| ------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------- |
| Registro por corpo mais índice na partícula | materiais diferentes no mesmo pool           | um pool por material: um estágio por material, sem interação entre eles |
| Classes por tipo além das três              | vocabulário de domínio; "todo tipo de corpo" | uma classe com `kind`: opções de todos os tipos misturadas              |
