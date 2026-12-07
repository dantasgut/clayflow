# Pontos de controle da 044

## 2026-12-07 — spec, plano e tarefas

- O usuário: "Pode começar" (item 2 da fila). Ramo `feature/044-relativo-a-camera` do `develop` em `43347f7c`.
- Levantamento por leitura do estado (posições, câmera, profundidade, física, o que depende da coordenada absoluta).
- Spec `30236f5b`, plano `41972703`, tarefas `effd0c3f` (66 em 11 fases).
- Decidido no plano (research.md): bloco de 1024 m; divisão no empacotamento; composição relativa à câmera com o
  deslocamento exato da câmera para o quadro anterior; dupla precisão emulada numa invocação da GPU por quadro para os
  índices absolutos; profundidade `depth32float` invertida com o longe infinito; física com bloco por corpo rígido e
  âncora por domínio; as vistas com atlas de sombra único e malha adaptativa única.

## 2026-12-07 — fase 1: a referência

**Feito**

- O smoke `farOrigin` com os cinco casos (imagem, tremor, travessia, profundidade, trajetória), motor contra motor.
- Rodado na partida (`baseline.md`): todos os casos longe da origem falham, como esperado. A 10^7 m a caixa do caso do
  tremor nem aparece; a imagem difere em quase todos os pixels; a trajetória erra 45 cm em 1,5 s. Perto da origem, a
  profundidade de hoje já perde a 1 km: a placa de trás, 1 cm atrás, aparece inteira.
- As medidas de GPU e CPU da partida: a árvore é a mesma do fechamento da 043, medida hoje; reusada sem medir de novo.

**Tentado e desfeito**

- A primeira medida do tremor dava 0,12 px: o critério contava como "claro" o fundo inteiro. Passou a contar o que
  difere do fundo; a profundidade passou a exigir que a placa da frente apareça (sem isso, "zero pixels da de trás"
  não provava nada).

**A seguir**: fase 2, a profundidade invertida.
