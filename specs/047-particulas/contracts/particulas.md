# Contrato: sistemas de partículas

## Autor

```ts
// Efeito
const faiscas = new ParticleSystem({ capacity: 100_000, attributes: { color: 'vec4f', size: 'f32' },
    collision: { onHit: 'bounce', event: true }, material: ferroQuente, whenFull: 'oldest' });
new ParticleSource({ target: faiscas, rate: 5000, shape: new ConeEmitterShape(...), lifetime: 1.5 });
new UpdateFunction({ code: `fn particle_update_fn(p: ParticleView, data: Params) -> ParticleChange { ... }` });

// Torneira: a fonte emite num fluido
new ParticleSource({ target: agua /* FluidBody */, rate: 2000, shape: bocal });

// Molécula
const O = new Species({ mass: 15.999, charge: -0.834, radius: 1.5 });
new PairInteraction({ a: O, b: O, kind: 'lennardJones', epsilon, sigma, cutoff });
new Bond({ a, b, length, stiffness });  new Angle({ a, b, c, angle, stiffness });
new Thermostat({ temperature: 300 });

// Orbital
new ParticleSystem({ capacity: 1_000_000, sample: new HydrogenOrbital(2, 1, 0) });

// Fumaça
const gas = new GasVolume({ box, resolution });
new ParticleDeposit({ from: fuligem, to: nevoa, fields: ['density', 'temperature'] });
```

## Pontos de extensão novos

```wgsl
fn particle_update_fn(p: ParticleView, data: $P) -> ParticleChange     // atributos, morte
fn pair_force_fn(a: PairSide, b: PairSide, r: vec3f, data: $P) -> PairResult   // força em a, energia
fn density_field_fn(x: vec3f, time: f32, data: $P) -> vec2f            // amplitude complexa
```

## Solver

Um solver de partículas adota por slot: vida (`particle_life`), atributos, fontes, a fase de contato (046), o
material (045).
