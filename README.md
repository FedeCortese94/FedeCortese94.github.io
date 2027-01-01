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
- **Registro rápido.** En la misma pantalla, los botones 🍼 Mema, 💩 Popó y 💧 Pipí guardan el registro con un solo toque, con la hora actual. Debajo se ve el recuento del día (por ejemplo, 🍼 3 · 💩 1), el último de cada tipo por separado, y el contador se reinicia solo al cambiar de día. Toca **Editar** para corregir la hora, el tipo o añadir una nota. **Ver historial** muestra todos los registros agrupados por día; también se consultan día a día desde el **Calendario**.
- **Fotos.** **Foto del mes** tiene 12 espacios fijos, del mes 1 al primer cumpleaños. **Recuerdos** admite cualquier foto con título, fecha y nota. Toca una foto ya guardada para corregir su título, fecha o nota, o para reemplazarla.
- **Calendario.** Selecciona un día para ver o crear citas, y para consultar los registros rápidos (mema, popó, pipí) de ese día, agrupados en un desplegable "Registros rápidos" al final de la tarjeta del día. Las citas ya pasadas desaparecen de "Próximas citas" automáticamente, pero siguen consultables seleccionando su fecha. **Registrar peso** y **Registrar altura** guardan mediciones con fecha y nota; cada historial muestra un gráfico de la evolución con todos los registros, y debajo la lista con los últimos 5 (el peso al nacer se ve aparte, sin contar como registro).
- **Recordatorio de citas.** Desde **Perfil → Recordatorio de citas**, al activarlo el iPhone avisa con una notificación 24 horas antes de cada cita, aunque JULIAPP esté cerrada. El aviso que llega es siempre genérico (no dice de qué cita se trata): el buzón de notificaciones solo conoce la fecha/hora de cada cita, nunca su título ni su nota, que siguen viajando solo entre los dos iPhones emparejados.

## Copia de seguridad

Desde **Perfil**:

- **Exportar copia de seguridad** descarga un único archivo con todo el diario, incluidas las fotos.
- **Restaurar copia de seguridad** carga un archivo exportado anteriormente. Antes de reemplazar nada, la app muestra un resumen de lo que contiene el archivo y pide confirmación, porque sustituye todo lo que hay guardado en el iPhone.

Guarda el archivo exportado en un lugar seguro (Archivos, iCloud, correo) para no perder el diario si cambias de teléfono.

## Compartir el diario entre dos iPhones

Desde **Perfil → Compartir el diario**:

1. En el primer iPhone, toca **Vincular con otro iPhone → Mostrar mi código**.
2. En el segundo, toca **Vincular con otro iPhone → Escanear su código** y apunta la cámara al código del primero. Solo hace falta hacerlo una vez.
3. El iPhone que muestra el código es el diario central: si los dos ya tenían datos propios, en esa primera conexión gana lo que haya en el que mostró el código (sin perder los registros que el otro ya tuviera, que igual se suman).

A partir de ahí, mientras los dos iPhones tengan la app abierta a la vez, los cambios se intercambian solos en cuanto se guardan, sin ningún paso extra. Si no se han visto todavía (o se perdió la conexión), el botón **Sincronizar ahora** fuerza el reintento.

Lo habitual es que uno guarde algo con el otro iPhone cerrado: para eso, cada guardado deja además una copia cifrada en un casillero de espera, y en cuanto el otro vuelve a abrir JULIAPP lo primero que hace es revisar ese casillero y aplicar lo que encuentre, antes de intentar nada más. La llave de ese cifrado nace del propio código de vinculación y nunca sale de los dos iPhones: el casillero guarda bytes que no puede leer. *(Un emparejamiento hecho antes de esta versión necesita desvincularse y volver a vincularse una vez para tener esta llave.)*

- Si ambos añaden cosas distintas estando separados, al reconectar se quedan las dos.
- Si los dos editan **lo mismo** de forma distinta, la app no decide por su cuenta: aparece en **Resolver conflictos**, mostrando ambas versiones para elegir.
- Si por error se registra un sueño que se solapa con otro (por ejemplo, los dos lo anotaron a la vez), aparece un aviso en la pantalla de sueño para revisarlo.
- **Desvincular** corta el enlace entre los dos teléfonos sin borrar nada de lo ya guardado en ninguno.

Esto no pasa por ningún servidor de terceros con el diario: los dos teléfonos se conectan directamente entre sí. Solo usan un intermediario mínimo, propio, para encontrarse al principio (un simple "cartero" que entrega el apretón de manos de conexión y lo olvida a los pocos segundos); nunca llega a ver fotos, nombres ni ningún dato del diario.

## Probar en el ordenador (solo para desarrollo)

Ejecuta **Iniciar JULIAPP.cmd** (requiere Node.js) y abre http://localhost:4317. Este servidor es solo para previsualizar cambios; la app instalada en el iPhone no lo necesita para nada.

## Predicción de sueño

La documentación pública de [Napper](https://napper.app/us/) y sus [respuestas en App Store](https://apps.apple.com/us/app/napper-baby-sleep-tracker/id1491340863?see-all=reviews) describen un horario que aprovecha la edad y el historial de sueño. JULIAPP implementa una heurística propia con un punto de partida por edad, medianas de los últimos 21 días y la hora habitual de acostarse. El despertar se estima tras registrar noches o siestas completas.
