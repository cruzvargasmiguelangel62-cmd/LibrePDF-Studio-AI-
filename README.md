# LibrePDF Studio AI

Editor de PDF **gratuito y de código abierto** para Linux, Windows y macOS, hecho con **Tauri v2 + Rust + React**. Pensado como alternativa libre a las funciones de pago de Acrobat Pro, con **IA opcional** que puede manejar todas las herramientas del editor.

> Licencia: **MIT** (ver [`LICENSE`](LICENSE)). Úsalo, modifícalo y redistribúyelo libremente.

## Edición pública y edición privada

Este repositorio es la **edición pública**: contiene el núcleo del editor, listo para usar y para que lo modifiques. El autor mantiene además una **copia privada** con ajustes y datos personales que **no** se publican. Nada de eso hace falta para usar este proyecto, y no se aceptan ni se esperan dependencias de ella.

- Haz fork y cambia lo que quieras; puedes mantener tu propia versión privada igual que hace el autor.
- Nunca se suben claves de API, configuraciones personales ni documentos del autor. Tu configuración de IA se guarda solo en tu equipo.

## Qué incluye

**Edición**: editar y agregar texto directamente sobre el PDF (conserva fuente, tamaño y color), mover elementos en tiempo real, resaltar, subrayar, tachar, formas, dibujo libre, firmas, sellos, imágenes, notas y enlaces, censura real de texto, marca de agua, encabezados/pies y numeración, recorte, rotar/borrar/reordenar páginas (miniaturas con arrastrar y soltar), unir, extraer y dividir, marcadores y propiedades.

**Formularios interactivos**: rellenar escribiendo sobre la página, y un **diseñador** para crear formularios rellenables (texto, texto largo, casillas, opciones, listas, firma, botones, campos obligatorios, validaciones de número/fecha/correo), mover y redimensionar campos, exportar/importar respuestas (JSON/CSV) y aplanar.

**Seguridad y tamaño**: cifrado **AES-256** con contraseña (y generador de contraseñas fuertes), abrir PDF protegidos, sanitizar metadatos, **optimizar/comprimir** imágenes con tres niveles sin pérdida visible, comparar dos PDF, detección de datos sensibles (RFC, CURP, correos, importes).

**OCR 100 % offline** (Tesseract, español + inglés, incluido en `public/ocr`): con mejora de contraste, detección de tablas y aviso si la página ya trae texto real.

**Conversión**: PDF ↔ imágenes, a Word, tablas a CSV.

**IA opcional (tú eliges el motor)**:

| Motor | Requiere |
|---|---|
| Motor local Rust | Nada (búsqueda y reglas; **no** es IA generativa) |
| Claude Code / Gemini CLI | Tu suscripción, sin API key (el programa debe estar instalado e iniciada la sesión) |
| Ollama | Modelo local en tu PC |
| Gemini, Anthropic, Groq, OpenAI-compatible | Tu propia API key |

Con una IA conectada hay **modo agente** (la IA ejecuta acciones sobre el PDF: editar, rellenar formularios, traducir *sobre el propio PDF*, reordenar páginas…), OCR con IA y adjuntos (fotos y PDF) en el chat. La app muestra qué puede y qué no puede hacer cada motor. Los resultados se aplican en el PDF, con confirmación cuando es destructivo.

## Limitaciones conocidas (honestas)

- **Firmas digitales criptográficas** (certificados): no están implementadas; sí se pueden crear campos de firma y firmas dibujadas.
- Las validaciones JavaScript de los formularios (número, fecha, correo) y el botón *Imprimir* funcionan en Acrobat y Chrome; otros lectores las ignoran.
- El texto que forma parte de una imagen no se puede traducir ni editar; usa OCR.
- La traducción y el modo agente dependen de la calidad del modelo que conectes.
- Todavía no hay instaladores empaquetados (`.deb`, `.AppImage`, `.msi`); se ejecuta desde el código.
- Probado sobre todo en Linux. Windows y macOS deberían funcionar (Tauri), pero están menos probados.

## Ejecutar desde el código

Requisitos: [Node.js](https://nodejs.org) 18+, [Rust](https://rustup.rs) estable.

- **Linux (Debian/Ubuntu)**: `sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev build-essential pkg-config`
- **Windows**: Visual Studio Build Tools (C++) y WebView2.
- **macOS**: Xcode Command Line Tools.

```bash
git clone https://github.com/cruzvargasmiguelangel62-cmd/LibrePDF-Studio-AI-.git
cd LibrePDF-Studio-AI-
npm install
npx tauri dev        # app de escritorio (o ./iniciar.sh en Linux)
npm run dev          # solo el frontend en el navegador (sin las funciones de Rust)
```

Pruebas de Rust: `cd src-tauri && cargo test` (con `TEST_PDF=ruta.pdf` para las pruebas con documentos).

> No ejecutes el proyecto desde un USB montado con `noexec`: copia la carpeta a tu disco.

## Estructura

- `src/` interfaz React/TypeScript: `App.tsx`, `agent.ts` (modo agente), `proTools.ts` (anotaciones, formularios…), `translate.ts`, `ocr.ts`/`ocrPrep.ts`, `components/`.
- `src-tauri/src/` Rust: `ai_engine.rs` (proveedores de IA), `text_surgery.rs` (edición quirúrgica del texto), `pdf_security.rs` (AES-256 y optimización), `pdf_core.rs`, `pii_diff.rs`.
- `public/ocr/` datos de Tesseract para OCR sin internet.

## Contribuir

Los issues y pull requests son bienvenidos. Al contribuir aceptas que tu aporte se publique bajo la licencia MIT.
