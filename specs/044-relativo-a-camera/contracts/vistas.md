# Contrato: as vistas

## Para a aplicação

```ts
const espelho = new OffscreenRenderTarget({ width: 512, height: 512 });
const vista = world.insert(new View({ camera: cameraDoEspelho, target: espelho }));
// a textura do espelho pode ser lida por um material da cena principal
world.remove(vista); // libera os recursos da vista
```

- A vista principal existe sempre que há câmera ativa e tela; a aplicação não a cria.
- Uma vista desligada no quadro não desenha; o histórico dela fica.

## Para quem escreve um estágio

- Um estágio declara que depende da vista quando lê a câmera ativa ou os alvos do quadro; o motor o instancia por
  vista. Os que não declaram rodam uma vez.
- Recursos com estado entre quadros de um estágio por vista ganham um descritor por vista (o mesmo Resource).
- O grafo exportado mostra `nome@vista` para os nós por vista.
