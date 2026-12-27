# JULIAPP

Diario familiar en español para registrar el sueño, guardar fotos, organizar citas y anotar el peso. Todo se guarda en el propio iPhone: funciona sin conexión y no depende de ningún ordenador encendido.

## Instalar en el iPhone

1. Abre la dirección publicada de JULIAPP en **Safari** (no en Chrome ni otro navegador).
2. Pulsa **Compartir** (el icono del cuadrado con la flecha) → **Añadir a pantalla de inicio** → **Añadir**.
3. Abre JULIAPP desde el nuevo icono. A partir de ese momento funciona en modo avión, sin internet.

No hace falta instalar ningún certificado, cambiar ajustes de confianza, conectar el iPhone al ordenador ni repetir la instalación.

## Primer uso

Al abrir la app por primera vez, pulsa **Configurar perfil** y completa el nombre y la fecha de nacimiento (el resto de datos son opcionales y se pueden corregir luego desde el icono ⚙ **Perfil**).

Si ya tienes una copia de seguridad (por ejemplo, de una instalación anterior), puedes cargarla desde **Perfil → Restaurar copia de seguridad** en lugar de escribir los datos de nuevo.

## Usar el diario

- **Sueño.** Pulsa **Iniciar siesta** o **Iniciar noche** para empezar a medir, y **Ya despertó** para terminar. Si olvidaste registrar un sueño, usa **Añadir manualmente**. El reloj de la parte superior estima la próxima siesta, el próximo sueño nocturno o la hora de despertar, según la edad y los registros recientes.
- **Registro rápido.** En la misma pantalla, los botones 🍼 Biberón, 💩 Popó y 💧 Pipí guardan el registro con un solo toque, con la hora actual. Debajo se ve el recuento del día (por ejemplo, 🍼 3 · 💩 1) y el último registrado; el contador se reinicia solo al cambiar de día. Toca **Editar** para corregir la hora, el tipo o añadir una nota. **Ver historial** muestra todos los registros agrupados por día; también se consultan día a día desde el **Calendario**.
- **Fotos.** **Foto del mes** tiene 12 espacios fijos, del mes 1 al primer cumpleaños. **Recuerdos** admite cualquier foto con título, fecha y nota. Toca una foto ya guardada para corregir su título, fecha o nota, o para reemplazarla.
- **Calendario.** Selecciona un día para ver o crear citas, y para consultar los registros rápidos (biberón, popó, pipí) de ese día. Las citas ya pasadas desaparecen de "Próximas citas" automáticamente, pero siguen consultables seleccionando su fecha. **Registrar peso** guarda pesajes en gramos con fecha y nota; el historial se muestra ordenado junto con el peso al nacer.

## Copia de seguridad

Desde **Perfil**:

- **Exportar copia de seguridad** descarga un único archivo con todo el diario, incluidas las fotos.
- **Restaurar copia de seguridad** carga un archivo exportado anteriormente. Antes de reemplazar nada, la app muestra un resumen de lo que contiene el archivo y pide confirmación, porque sustituye todo lo que hay guardado en el iPhone.

Guarda el archivo exportado en un lugar seguro (Archivos, iCloud, correo) para no perder el diario si cambias de teléfono.

## Compartir el diario entre dos iPhones

Todavía no está disponible. Está previsto para una siguiente fase, para que dos iPhones en la misma Wi-Fi puedan ver y editar el mismo diario sin depender de un ordenador.

## Probar en el ordenador (solo para desarrollo)

Ejecuta **Iniciar JULIAPP.cmd** (requiere Node.js) y abre http://localhost:4317. Este servidor es solo para previsualizar cambios; la app instalada en el iPhone no lo necesita para nada.

## Predicción de sueño

La documentación pública de [Napper](https://napper.app/us/) y sus [respuestas en App Store](https://apps.apple.com/us/app/napper-baby-sleep-tracker/id1491340863?see-all=reviews) describen un horario que aprovecha la edad y el historial de sueño. JULIAPP implementa una heurística propia con un punto de partida por edad, medianas de los últimos 21 días y la hora habitual de acostarse. El despertar se estima tras registrar noches o siestas completas.
