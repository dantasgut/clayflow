# Contrato: a posição relativa

## Para a aplicação

- `Transform.position`, `Light.position`, a posição dos emissores e dos colisores e a posição inicial dos corpos
  continuam a ser números do JS. Qualquer valor até `±10^7 m` (e além) é guardado sem perda: a divisão em bloco e local
  é do motor.
- Nada muda para cenas perto da origem.

## Para quem escreve um estágio (WGSL)

- `WorldTransform.world`: matriz relativa à câmera da vista. A posição de um vértice no referencial é `world · p`.
- A câmera está na origem do referencial: um raio da câmera parte de `0`. `cameras[..].position` é `0`; a posição
  absoluta está em `block` e `local`.
- Comparar com o quadro anterior:
  - um ponto do quadro atual: `previousViewProjection · p` (já levada ao referencial atual);
  - um ponto pela matriz do quadro anterior (`WorldTransform@1`): `previousViewProjection · (prevWorld · p − motion)`.
- Precisar da posição absoluta: pelos índices por quadro que a câmera publica (célula, página, planeta, ruído), nunca
  somando `block · S` em `f32` por pixel.
- A física: as posições do solver são locais ao bloco do corpo ou à âncora do domínio. Entre dois corpos, a diferença é
  `f32(Ba − Bb) · S + (La − Lb)`.
- Profundidade: longe = `0`, perto = `1`; céu é profundidade `0`; teste de "mais perto" é `>`.
