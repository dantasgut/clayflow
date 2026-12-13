# Implementation Plan: As partículas num molde só

**Branch**: `feature/047-particulas` | **Date**: 2026-12-11 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/047-particulas/spec.md`

## Summary

Todo sistema de partículas passa a ser um corpo de partículas em pool com partes declaradas: atributos, vida, fontes,
forças, interação, colisão, evolução, morte, desenho. Os fluidos já são assim; o emissor e as secundárias entram no
molde. Os corpos moles ficam fora (são corpos da 045, decisão do usuário de 2026-12-13) e reusam a infraestrutura de
pontos que o molde consolida. Sobre ele:

1. Vida e nascimento na GPU dentro de qualquer pool; anel com política declarada.
2. Atributos do autor por partícula; evolução pela idade.
3. Fontes novas (malha, volume, partícula, evento de colisão, rajada).
4. Desenho: cor e tamanho por partícula, cartão, transparência ordenada, malha instanciada, rastro.
5. Partículas que emitem luz.
6. A ponte com volumes (depósito na névoa) e o gás em grade para fumaça e fogo.
7. Interação entre pares por espécie, ligações, longo alcance, termostato.
8. Amostragem de um campo de densidade (orbitais).

As nuvens do céu ficam no módulo volumétrico. Decisões em [research.md](research.md).

## Technical Context

**Language/Version**: TypeScript 5.9 (strict), ESM; WGSL

**Primary Dependencies**: WebGPU; nenhuma dependência nova

**Storage**: N/A; fixtures dos smokes

**Testing**: Vitest (anel, formas de emissão, funções do hidrogênio e forças entre pares contra referência em 64 bits
na mesma representação, composição dos pontos novos); smokes `particleEffects`, `smoke`, `embers`, `molecules`,
`orbitals`, `particleVolume` e os existentes

**Target Platform**: Chrome/Edge com WebGPU; piso Apple M4

**Project Type**: biblioteca (engine)

**Performance Goals**: 1 milhão de partículas de efeito com colisão e desenho no quadro de 60 Hz na máquina de
referência; os existentes sem regressão; cada estágio novo publicado como fração do quadro

**Constraints**: as mesmas da 046; reusar pools, conjunto de vivos, anel, grade, campos, pontos de extensão,
`ParticleFlow`, `FogVolume`, `RadixSort`, `Compaction`, `GraphColorer`; nada de química pronta no motor

**Scale/Scope**: 2 estágios que entram no molde (`EmitterFlow`, `DiffuseFlow`), 3 estágios novos (pares, gás,
depósito), 3 pontos de extensão novos, 4 materiais de desenho, 1 mudança no amostrador de emissores da iluminação

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

| Princípio                         | Situação                                                                                                       |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| I. Camadas                        | `elements/particles`, `elements/physics`, `elements/media`, `elements/material` (C3); desenho na apresentação. |
| II. Vocabulário na borda          | Sistema, fonte, espécie, ligação, termostato na borda; pools e marcas no núcleo.                               |
| III. Resource como contrato único | Toda parte do molde é Resource; atributos e vida são pools paralelos.                                          |
| IV. ECS e Flows                   | Três estágios novos no molde dos solvers; os existentes generalizados, não duplicados.                         |
| V. Testes                         | Referências publicadas na mesma representação; smokes pelo caminho de autoria.                                 |
| VI. Documentação                  | Guia de partículas novo; `metodos_simulacao_particulas.md` atualizado ao que existe.                           |
| VII. Série temporal               | Rastro, estado do anel e energia pelo canal temporal.                                                          |

Sem violações. Sem mudança de arquitetura. Um ponto de contato com a iluminação (o amostrador de emissores aceitar
esferas), feito no estágio dela.

## Project Structure

### Documentation (this feature)

```text
specs/047-particulas/
├── plan.md  research.md  data-model.md  quickstart.md
├── contracts/particulas.md
├── checkpoints.md
└── tasks.md
```

### Source Code (repository root)

```text
src/elements/particles/
├── ParticleSystem.ts, ParticleSource.ts, ParticleLife (esquema), UpdateFunction
├── shapes/               # caixa, malha, volume, partícula, evento
├── EmitterFlow.ts        # vira o estágio das partículas de efeito
├── DiffuseFlow.ts        # vira fonte e função de evolução sobre o molde
├── pairs/                # Species, PairInteraction, Bond, Angle, Torsion, Thermostat, PairFlow
├── gas/                  # GasVolume, GasFlow
├── deposit/              # ParticleDeposit, ParticleDepositFlow
└── sampling/             # DensityFieldFunction, HydrogenOrbital, o caminhante
src/elements/material/    # cartão, transparência, malha instanciada, rastro
src/presentation/flows/   # ParticleFlow: atributos, ordenação, instâncias, fita
src/elements/media/       # FogVolume: grade escrita na GPU, emissão por célula
src/elements/lighting/    # amostrador de emissores: esferas
```

**Structure Decision**: tudo sob `elements/particles`, com subpastas por parte. `ParticleEmitter` e
`ComputeParticleEmitter` ficam como nomes aceitos de `ParticleSource` com sistema implícito.

## Fases

| Fase | O que entrega                                                                                                            | Como se confere                                         |
| ---- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| A    | O molde: `ParticleSystem`, `ParticleLife`, nascimento na GPU em pool, anel com política; emissor e secundárias sobre ele | `particles` e `fluidBehavior` com as mesmas referências |
| B    | Atributos do autor, `particle_update`, fontes novas, fonte em fluido, colisão com efeito e evento                        | `particleEffects` (parte 1); a torneira                 |
| C    | Desenho: cor e tamanho por partícula, cartão, transparência, malha instanciada, rastro                                   | `particleEffects` (parte 2); 1 milhão no orçamento      |
| D    | Depósito em volume; volume lido como campo e como fonte; emissão por célula na névoa                                     | `particleVolume`: massa conservada                      |
| E    | Gás em grade; fumaça e fogo                                                                                              | `smoke`                                                 |
| F    | Partículas emissoras de luz                                                                                              | `embers`                                                |
| G    | Espécies, pares, Verlet, limites periódicos, termostato, energia                                                         | `molecules` (gás de uma espécie)                        |
| H    | Ligações, exclusões, longo alcance                                                                                       | `molecules` (água; cadeia de mil)                       |
| I    | Campo de densidade e orbitais                                                                                            | `orbitals`                                              |
| J    | Guia; inventário (SC-002); portões completos                                                                             | portões do servidor                                     |

Dependências: a fase A pede a fase A da 045 (registro por corpo) e a fase B da 046 (grade única); a fase B pede a
fase C da 046 (partículas sem percorrer todos os colisores) para o milhão de partículas; a fase H pede a árvore da 046.

## Complexity Tracking

| Ponto                            | Por que é necessário                                             | Alternativa mais simples rejeitada                    |
| -------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------- |
| Estágio de pares separado do SPH | forças do autor, Verlet, termostato; o SPH tem outro laço        | ponto de extensão dentro do SPH: mistura dois modelos |
| Gás em grade, não em partículas  | o gás enche o espaço; partículas só nas fontes e como traçadores | SPH de gás: bilhões de partículas para um recinto     |
| Soma por árvore                  | longo alcance com erro limitado sem transformada de Fourier      | corte simples: proibido pelo FR-013                   |
