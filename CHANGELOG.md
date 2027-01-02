# Changelog

Every release of Arca, newest first. The same notes are on the GitHub releases page
and in the app under Settings › About. Format: `## version — date`, one line with the
release title, an intro paragraph, then `###` sections with bullets.

## 1.65.1 — 2027-01-02
Un solo «Leer PDF de la DIAN» y datos del PDF que sobreviven

Correcciones pequeñas de la ventana de productos y de los datos que acompañan al PDF de la DIAN.

### 🐛 Correcciones
- **Botón duplicado:** en la ventana de productos, la fila compacta del PDF adjunto ya no repite «Leer PDF de la DIAN» cuando el selector vacío o el resumen ya lo muestran; en el modo de edición con productos guardados, esa fila compacta es el único sitio con el botón.
- **Datos del PDF al añadir la foto:** al adjuntar una foto sobre un recibo antiguo que era un PDF (pasado a su campo propio), se conservan el IVA declarado, el CUFE, el número de factura, el NIT del emisor y la fecha; solo se borran cuando el recibo se reemplaza de verdad.
- **Caché del lector de QR:** el archivo `zxing_reader.wasm` se sirve con `Cache-Control: private`, igual que el resto de rutas autenticadas.

## 1.65.0 — 2026-12-31
Foto y PDF de la DIAN juntos, y lectura siempre a la vista

Un mismo movimiento ya puede conservar a la vez la foto del recibo y la factura electrónica oficial de la DIAN. El botón «Leer PDF de la DIAN» está siempre disponible cuando hay un PDF adjunto, incluso si el movimiento ya tiene productos guardados.

### ✨ Novedades
- **Foto y PDF a la vez:** el PDF de la DIAN se guarda en su propio campo, sin reemplazar la foto ni los datos del QR. Puedes adjuntar, ver, descargar, reemplazar y quitar cada archivo por separado desde el resumen, Detalles, el menú «Más» y el visor del recibo. Si ya tenías un PDF antiguo en el campo de la foto, al adjuntar la foto se conserva automáticamente como PDF de la DIAN.
- **«Leer PDF de la DIAN» siempre visible:** aparece en el visor del recibo, en Detalles y en la ventana de productos, tanto si no hay líneas guardadas como si ya hay productos. Al abrirlo desde el visor, lee el PDF enseguida y pide el NIT del emisor solo si el archivo está cifrado; si el QR de la foto ya guardó ese NIT, se usa automáticamente.
- **NIT del comercio recordado:** el NIT con el que se abrió un PDF cifrado queda guardado en el movimiento al leerlo (sin esperar a guardar los productos) y Arca lo reutiliza en los PDF siguientes del mismo comercio o descripción; si el comercio es una cadena conocida (Ara, D1, Olímpica/SAO), usa su NIT público. Junto al PDF aparece un botón compacto que copia el NIT con un toque, en Detalles y en el visor del recibo.

## 1.64.1 — 2026-12-31
Lectura confiable del QR de las facturas DIAN

El lector local del código QR usa ahora el motor zxing-cpp en WebAssembly, incluido en la propia app, y decodifica los QR densos de los recibos de SAO, Ara y D1.

### 🐛 Correcciones
- **Código QR de la DIAN:** el lector del navegador usa `zxing-wasm` en lugar de `jsQR` y prueba primero la imagen completa y luego bandas superpuestas si el QR está en un recibo muy largo; el archivo `zxing_reader.wasm` se sirve desde la propia app, sin peticiones a CDN externos.

## 1.64.0 — 2026-12-31
Facturas de la DIAN sin GPU, con código QR y aviso de duplicados

Los recibos en PDF de la facturación electrónica colombiana ahora se leen en el servidor local sin usar la GPU ni ningún modelo de IA. También se lee el código QR de las fotos directamente en el navegador, sin enviar la imagen a ningún servicio, y se guardan los datos de la factura para verificarla en la DIAN y detectar facturas repetidas.

### ✨ Novedades
- **Facturas de la DIAN:** el botón «Leer PDF de la DIAN» abre las líneas de producto de los PDF cifrados de la Solución Gratuita DIAN con el NIT del emisor; si el PDF pide contraseña, aparece un campo para ingresarlo y el resumen queda listo para guardar con el IVA incluido y el CUFE.
- **Verificación en la DIAN:** cuando el recibo trae CUFE, el detalle del movimiento y la ventana de productos ofrecen «Ver en la DIAN», que abre el enlace oficial en una pestaña nueva y copia el NIT del emisor al portapapeles.
- **Código QR:** al abrir una foto de recibo se busca el QR localmente en el navegador y se guardan el CUFE, el número de factura, el NIT y la fecha, junto con una pista del total declarado. Nunca se conserva la identificación del adquiriente.
- **Aviso de duplicados:** si otra transacción ya tiene el mismo CUFE, el detalle y la ventana de productos lo avisan antes de guardar.

### 🐛 Correcciones
- **Recibos de SAO y Olímpica:** el parser de respaldo lee sus líneas de dos renglones, normaliza los kilogramos impresos en gramos, descuenta los bloques de «AHORRO» sobre la línea anterior y toma el total y el IVA declarados; los movimientos bancarios a nombre de SAO ya no se señalan como tienda distinta cuando el recibo dice «OLIMPICA S.A.».

## 1.63.0 — 2026-12-31
Nombres del recibo bajo demanda y totales como una factura

Las fotos del recibo siguen leyéndose siempre en el servidor local. Ahora puedes activar por separado que el proveedor de IA configurado limpie los nombres impresos de los productos, y el resumen del recibo se lee como una factura alineada a la derecha con el IVA ya incluido.

### ✨ Novedades
- **IA (opción activable):** nueva función «Limpieza de nombres de productos del recibo» en Ajustes › IA. Con un proveedor remoto empieza apagada y, si la activas, solo recibe los nombres impresos con las secuencias de 4 o más dígitos borradas: nunca la foto, los precios, las cantidades, el comercio, la fecha ni el CUFE. La extracción de respaldo y el OCR siguen siendo estrictamente locales.
- **Recibos:** en el modo de edición, precio unitario, total y descuento muestran el monto formateado (`$3.000`) dentro del propio campo y vuelven a un número fácil de editar al enfocarlo, conservando los decimales que trae el recibo (nunca se redondean).
- **Recibos:** el resumen termina en un bloque vertical alineado a la derecha con productos, subtotal, descuentos, «IVA incluido» cuando el recibo lo declara, total productos, total del movimiento y diferencia; el IVA se muestra como información ya incluida, nunca como un cargo adicional, y el IVA declarado se guarda con los productos: sigue ahí al cerrar y reabrir el movimiento, y se limpia al vaciar los productos o al cambiar o quitar la foto.

### 🐛 Correcciones
- **Recibos:** la normalización de las líneas del OCR es agnóstica al formato del recibo (Ara, D1 y genérico): tolera tablas con `|`, cantidades y unidades pegadas (`1UN`, `2UN`, `0,5KG`), líneas sin indicador de impuesto separado y recupera líneas que el parser de la cadena detectada no reconoció, sin aflojar la validación del EAN ni de los importes; el impuesto declarado (`TOTAL IMPUESTOS`, `TOTAL IVA`) ya no confunde un porcentaje (`19%`) con un valor en pesos y se descarta si es mayor que el total.

## 1.62.0 — 2026-12-31
Recibo y productos también en Detalles, sin mezclar códigos entre tiendas

La pestaña Detalles ahora muestra el recibo adjunto y el acceso directo a sus productos, la miniatura conserva su forma rectangular, y el catálogo local separa los códigos internos de cada cadena.

### ✨ Novedades
- **Recibos:** la pestaña Detalles incluye una tarjeta de recibo con miniatura rectangular (o icono de PDF), el botón «Ver el recibo» y, para imágenes, el botón de productos con el aviso de revisión pendiente cuando la IA termina.

### 🐛 Correcciones
- **Catálogo de productos:** los códigos de uso interno de las tiendas (prefijos GS1 200–299) se guardan por cadena o comercio (`scope`), de modo que un producto de Ara con código interno ya no reutiliza ni sobrescribe el nombre en D1 u otra tienda; los EAN globales siguen compartidos entre comercios.
- **Limpieza de nombres con IA:** se filtran los nombres sugeridos que cambian el producto por otra categoría (por ejemplo `CAMARON PRECOC C` convertido en «Carne de mariscos»); cuando una sugerencia no conserva las palabras clave del texto impreso se descarta y se usa una versión limpia del nombre original. El prompt local también prohíbe explícitamente esas sustituciones.
- **Recibos:** la miniatura de la ventana de productos usa `rounded-[8px]` fijo para que el radio de esquina del tema (`--radius-lg` de 18 px) no la convierta en una cápsula.

## 1.61.1 — 2026-12-31
El resumen del recibo se lee completo en el móvil

La tabla de productos del recibo ahora se adapta a las pantallas pequeñas y el estado del cuadre se ve de un vistazo, sin recorrer toda la lista.

### 🐛 Correcciones
- **Recibos:** en pantallas de menos de 640 px el resumen se muestra como lista compacta (producto y total en la primera línea; cantidad, precio unitario y descuento debajo, con el EAN cuando existe) y ya no se corta por la derecha ni exige desplazamiento lateral; la tabla de cinco columnas queda para pantallas medianas y grandes.
- **Recibos:** el chip de cuadre («Cuadra exacto» o «Diferencia: -$12.190») aparece junto al estado de guardado, al inicio del resumen, y la diferencia lleva el signo antes del monto, igual que en la columna de descuento; la barra inferior conserva Productos, Descuentos, Suma y Movimiento sin duplicar el chip.
- **Recibos:** los botones del pie de la ventana ya no parten su texto en dos líneas en pantallas angostas; en el móvil el botón principal dice «Guardar» y en escritorio conserva «Guardar productos».
- **Recibos:** la miniatura del recibo usa un radio de esquina pequeño y consistente en lugar del radio de píldora, para que una foto alta y angosta no parezca una cápsula.

## 1.61.0 — 2026-12-31
Los productos se leen como un resumen del recibo

La ventana de productos del recibo abre ahora en una tabla clara, con el mismo aspecto que la nómina, y deja elegir entre procesar con IA local o agregar las líneas a mano.

### ✨ Novedades
- **Recibos:** los productos se muestran en una tabla de resumen con cantidad, precio unitario, descuento y total, el código EAN bajo el nombre y un aviso ámbar en las filas que requieren revisión; debajo aparecen el número de productos, los descuentos, la suma y el total del movimiento con el estado de cuadre.
- **Recibos:** la miniatura del recibo se muestra como una tarjeta rectangular en lugar de una píldora, para que las fotos altas se lean bien.
- **Recibos:** con la lista vacía hay dos acciones claras («Procesar con IA local» y «Agregar a mano»), y mientras la IA trabaja un estado en vivo indica los segundos y que puedes cerrar la ventana sin interrumpir el proceso.
- **Recibos:** en el modo de edición, las etiquetas de precio unitario, total y descuento muestran el valor formateado en vivo sin estorbar al escribir.

### 🐛 Correcciones
- **Recibos:** se retira el botón de OCR y el aviso de suma de la fila superior cuando la lista está vacía; «Volver a procesar» queda junto al resumen y «Editar» permite ajustar cualquier fila sin perder el borrador.

## 1.60.0 — 2026-12-31
OCR de recibos en segundo plano, con alertas de tienda y total

### ✨ Novedades
- **Recibos:** la digitalización corre en segundo plano y sigue aunque cierres la ventana; el detalle del movimiento muestra los segundos en vivo y la ventana recupera el trabajo al volver a abrirla. Solo un recibo se digitaliza a la vez (la GPU local no admite dos).
- **Recibos:** si la foto parece de otra cadena (un Ara con el movimiento a nombre de D1, o al revés) o el total del recibo no cuadra con el del movimiento, la ventana de productos lo avisa claramente antes de guardar.
- **Recibos:** las fotos JPEG se guardan ya enderezadas (la rotación EXIF de la cámara se hornea en la imagen), y una foto acostada ofrece un botón «Girar 90°» desde el visor y desde la ventana de productos.

### 🐛 Correcciones
- **IA local:** la limpieza de nombres y la extracción de respaldo ahora piden al modelo una respuesta JSON con esquema estricto; `qwen3.5:2b` respondía mapas con índices en lugar de la lista pedida y se descartaba entera.
- **Recibos:** «Guardar productos» ya no se puede pulsar con la lista vacía, así no queda un «guardado» verde sin productos; borrar todos los guardados avisa de que el recibo quedó sin productos.

## 1.59.1 — 2026-12-31
El modelo local ya no pierde el tiempo pensando de más

### 🐛 Correcciones
- **IA local:** las llamadas al modelo local de texto ya no le piden «pensar» antes de responder (`reasoning_effort: "none"`), así que una respuesta JSON llega en segundos en lugar de en minutos. Si el servidor no acepta ese parámetro, se reintenta automáticamente sin él.
- **Probar conexión:** la prueba contra un modelo local tiene más margen (90 s) para que el modelo arranque en frío.
- **Recibos:** la limpieza de los nombres de productos con el modelo local tiene 60 s de margen, porque el modelo de texto acaba de cargar tras el OCR.

## 1.59.0 — 2026-12-31
Productos del recibo digitalizados en tu servidor

### ✨ Novedades
- **Recibos:** el detalle de un movimiento con foto del recibo permite leer sus productos con OCR local y revisarlos antes de guardarlos. El monto del movimiento no cambia.
- **Productos:** las líneas muestran cantidad, precio unitario, descuento y total; si la suma no cuadra con el movimiento, las filas sospechosas quedan marcadas para revisarlas.
- **Diccionario local:** los nombres de productos con código EAN se recuerdan en tu propio servidor para completar los recibos siguientes. Nunca se consulta un servicio externo.

## 1.58.0 — 2026-12-30
Recibos en PDF y mes de presupuesto para gastos

### ✨ Novedades
- **Recibos:** al adjuntar un recibo puedes elegir una foto de la galería, tomar una foto o subir un PDF. El PDF se abre en una pestaña aparte y se puede descargar como el resto.
- **Recibos:** si la subida falla, el detalle del movimiento muestra un aviso claro en lugar de quedarse callado.
- **Presupuesto:** un gasto puede contar en otro mes por decisión tuya, por ejemplo una compra del 30 de diciembre que quieres contar en enero. Su fecha real no cambia para saldos, conciliaciones, extractos ni emparejamiento de transferencias.
- **Presupuesto:** una categoría de ahorro (dinero aparte, no gasto) no ofrece «Cuenta en» y nunca cuenta en otro mes.
- **Actividad e Inicio:** el gasto movido a otro mes muestra «Cuenta en enero» (o el mes elegido).

## 1.57.0 — 2026-12-29
Inicio de sesión con Pocket ID (OIDC nativo)

### ✨ Novedades
- **Inicio de sesión:** se puede activar el inicio de sesión con Pocket ID o cualquier proveedor OIDC compatible (PKCE `S256`). La contraseña local sigue funcionando como respaldo.
- **Ajustes › Seguridad:** cada persona puede vincular o desvincular su cuenta de Pocket ID. El inicio de sesión solo entra con una cuenta ya vinculada, nunca la vincula sola por correo.
- **Grupos:** si se configura un grupo permitido, solo entran las cuentas que pertenecen a él, consultando también el endpoint de información de usuario cuando el token no trae los grupos.
- **Segundo factor:** al entrar con OIDC, el segundo factor lo pone el proveedor de identidad (por ejemplo, una passkey de Pocket ID); el TOTP local solo se aplica al entrar con contraseña.

## 1.56.0 — 2026-12-29
Marcar un cargo como «Por confirmar» desde su detalle

### ✨ Novedades
- **Detalle del movimiento:** puedes marcar un gasto como «Por confirmar» o confirmarlo a mano desde el menú «Más acciones», sin esperar al aviso del banco. Solo se aplica a gastos no emparejados como transferencia interna y no a meses cerrados.

### 🐛 Correcciones
- **Cargos pendientes:** «COMPRA ANULADA» y «ANULADA» se reconocen como reversos aunque no nombren el comercio.
- **Avisos del banco:** la cuenta de destino de los avisos duplicados se guarda normalizada, igual que en el resto de coincidencias.

## 1.55.0 — 2026-12-29
Avisos del banco duplicados y reembolsos más prudentes

### 🐛 Correcciones
- **Avisos del banco:** un mismo movimiento avisado por SMS y por correo, con distinta huella, ya no se anota dos veces. Las transferencias al mismo minuto a destinos diferentes siguen siendo movimientos distintos.
- **Cargos pendientes:** el cobro definitivo de un pendiente avisado por SMS y correo a la vez se reclama y confirma sin dejar el pendiente abierto.
- **Reembolsos:** un reembolso con dos cargos iguales del mismo comercio ya no elige uno al azar; solo empareja si uno sigue pendiente. Nunca oculta una transferencia entre cuentas propias ni un cargo que solo comparte palabras genéricas como «TIENDA».
- **SMS del banco:** los mensajes que no vienen de un código corto ya no bloquean la cola de avisos.
- **Ingesta:** el listado de SMS leídos rechaza cuerpos de más de 10 KB.
- **Ajustes › Teléfono:** se muestran hasta 200 avisos publicitarios, en lugar de 50, sin recortar los demás.

## 1.54.1 — 2026-12-29
Transferencias avisadas por el banco entre cuentas propias

### 🐛 Correcciones
- **Avisos del banco:** cuando un aviso de transferencia trae el número completo de una de tus cuentas, el saldo de la cuenta de destino cambia al momento y el aviso real del otro extremo sustituye el movimiento provisional sin contar el dinero dos veces.
- Las transferencias ya anotadas con el número completo de tu cuenta de destino se completan una sola vez al arrancar.
- Los números de cuenta escritos con guiones, paréntesis o prefijo de país se reconocen igual.

## 1.54.0 — 2026-12-29
SMS del banco

### ✨ Novedades
- **Teléfono:** los SMS de Bancolombia que captura Arca Captura se anotan solos con el servicio de ingesta, sin duplicar el aviso que llega por correo.

## 1.53.0 — 2026-12-29
Distintivo «Por confirmar»

Los cargos pendientes se reconocen en la propia lista.

### ✨ Novedades
- **Movimientos e Inicio:** un cargo pendiente lleva el distintivo «Por confirmar» en la lista, en la actividad reciente y en su detalle, hasta que se confirme o se borre. También en «Por revisar» y en el detalle de categoría y de comercio.
- Los cargos pendientes y los reembolsos anotados a mano cuentan igual que los avisados por el banco, incluidos los ya anotados en los últimos 30 días.

## 1.52.0 — 2026-12-28
Cargos por confirmar y reembolsos

### ✨ Novedades
- **Inicio:** los cargos que el banco avisa como pendientes (TEMP AUTH, PENDING) quedan «por confirmar»: cuentan en el saldo y dices si se cobraron o los borras.
- El cobro definitivo de un cargo pendiente no se cuenta dos veces, y el extracto de la tarjeta los confirma solo.
- Un reembolso del mismo comercio y monto saca el cargo y la devolución de los informes.

## 1.51.1 — 2026-12-28
Correcciones tras una revisión

### 🐛 Correcciones
- La cuenta de destino solo se anota con el número completo que trae el aviso, nunca con sus últimos dígitos: un pago a otra persona no puede quedar oculto como transferencia propia.
- **Ajustes › Teléfono:** un recibo de tu pedido o viaje con descuento ya no se oculta como publicidad.
- La IA solo recibe algo sin que se lo pidas si es tu propio servidor o un modelo que no guarda datos, y no se le pregunta dos veces lo mismo.
- RappiPay, recargas y nombres parecidos ya no se toman por domicilios, transporte o videojuegos.

## 1.51.0 — 2026-12-28
Categorías sugeridas para comercios nuevos

### ✨ Novedades
- **Revisar:** arca reconoce por el nombre servicios conocidos (software, streaming, juegos, domicilios, transporte, gimnasio) y sugiere su categoría.
- **Ajustes › IA:** con «Sugerencias de categorías» encendida, las compras con tarjeta de comercios desconocidos llegan con una sugerencia; solo se envía el nombre del comercio.

## 1.50.1 — 2026-12-28
Ofertas sobre «tu pedido»

### 🐛 Correcciones
- **Ajustes › Teléfono:** una oferta que habla de «tu pedido» también se oculta como publicidad.

## 1.50.0 — 2026-12-28
La publicidad del teléfono se reconoce mejor

### ✨ Novedades
- **Ajustes › IA:** «Publicidad en los avisos del teléfono» (apagada hasta que la enciendas) pregunta a tu servicio de IA por los avisos de apps de pedidos y viajes que las reglas no reconocen.

### 🐛 Correcciones
- **Ajustes › Teléfono:** se oculta también la publicidad que dice «Aplican TyCs».

## 1.49.1 — 2026-12-28
La cuenta de destino de tus transferencias se anota sola

### 🐛 Correcciones
- **Avisos del banco:** en una transferencia a una de tus cuentas ya no hay que elegir a mano la cuenta de destino. Se compara el número completo cuando el aviso lo trae y, si no, sus últimos dígitos.

## 1.49.0 — 2026-12-28
Ordenar las notificaciones del teléfono

### ✨ Novedades
- **Ajustes › Teléfono:** la publicidad queda oculta (se puede ver con un toque) y la lista se puede filtrar por app.

## 1.48.1 — 2026-12-28
Límites para el envío del teléfono

### 🐛 Correcciones
- **Ajustes › Teléfono:** cada teléfono tiene un máximo de envíos por minuto y queda registro de las vinculaciones anteriores.

## 1.48.0 — 2026-12-28
Recibir las notificaciones del teléfono

Primer paso para registrar pagos desde las notificaciones: de momento solo se recogen.

### 🚀 Novedades
- **Ajustes › Teléfono:** vincula la app Android y revisa lo que envían tus apps de pago. No crea movimientos y se borra a los 90 días.

## 1.47.8 — 2026-12-27
Las pantallas visitadas abren al instante

### 🐛 Correcciones
- **Sin esperas al volver:** las pantallas se guardan en el dispositivo y solo se vuelven a cargar cuando algo cambia, aquí o en el otro teléfono.
- **Primera visita:** las pantallas de la barra inferior se cargan por adelantado.

## 1.47.7 — 2026-12-27
Inicio más ligero

### 🐛 Correcciones
- **Inicio:** ya no descarga todos los Ajustes por adelantado; tu foto abre la pantalla de Ajustes.
- **Velocidad:** las alertas, el patrimonio y la clasificación de movimientos se calculan menos veces.

## 1.47.6 — 2026-12-27
Navegar entre pantallas, sin esperas

### 🐛 Correcciones
- **Velocidad:** los cálculos pesados se guardan mientras tus datos no cambien. Al guardar o importar algo, se vuelven a hacer.

## 1.47.5 — 2026-12-27
Las pantallas vuelven a abrir rápido

### 🐛 Correcciones
- **Velocidad:** Inicio, Por venir, Deudas, Metas, Salud y Proyección calculaban lo mismo varias veces en cada carga; ahora una sola.

## 1.47.4 — 2026-12-27
Claridad en el móvil

### 🐛 Correcciones
- **Sueldo de fin de mes:** en el móvil, los movimientos dicen para qué mes cuentan.
- **Guardar:** al guardar un movimiento aparece «Guardado», y una meta incompleta dice qué falta.
- **Textos:** traducidas dos ventanas que salían en inglés o neerlandés; «Arriendo», bancos colombianos en Importación y plurales correctos.
- **Móvil:** enlaces más fáciles de tocar y la clave de autenticación se ve entera.
- **Registro:** un recibo nuevo no aparece vencido y la regla del número se muestra como recomendación.

## 1.47.3 — 2026-12-27
Correcciones de una revisión independiente

### 🐛 Correcciones
- **«Es este»:** ya no propone el pago de otro mes, que hacía subir «Libre» sin haber plata.
- **Deudas:** solo el desembolso inicial de un préstamo se ignora; lo prestado después sí suma. Un cargo pequeño ya no marca la cuota como pagada.
- **Con plata faltando:** Metas y Deudas lo avisan, Metas no aconseja ahorrar y los presupuestos dicen «sin gastar».
- **IA:** no se reutiliza un resumen escrito con otra cifra y el filtro de consejos de ahorro es más estricto.
- **Extractos:** el aviso también detecta los meses recientes sin movimientos.

## 1.47.2 — 2026-12-27
Detalles de la revisión

### 🐛 Correcciones
- **Iconos:** las marcas con dibujo blanco (como Uber) ya se ven.
- **Deudas:** una cuota pagada antes de su primer vencimiento aparece pagada.
- **Lectura:** los nombres en MAYÚSCULAS del banco se muestran normales, los montos salen completos en el móvil, Mi nómina pone nombre a sus botones y el plan de la proyección dice que es planeado.

## 1.47.1 — 2026-12-27
Errores y textos encontrados en la revisión

### 🐛 Correcciones
- **Detalle de un movimiento:** quitado un «0» suelto.
- **Asistente de pago:** la tasa sale con dos decimales y los montos grandes caben en su casilla.
- **Inicio:** si este mes no queda nada por pagar, dice cuánto vence antes del próximo pago.
- **Textos más claros:** movimientos con nombre en dos líneas, «por repartir» en Por persona, colchón en Salud, saldo de partida en Cierre de mes y días sin «º».

## 1.47.0 — 2026-12-27
Recibos enlazados con su pago y aviso de extractos que faltan

### ✨ Novedades
- **«Es este»:** en Por venir, cada recibo marcado pagado sin movimiento propone el pago que ya está en Arca; al enlazarlo deja de contarse dos veces.
- **Meses sin movimientos:** Inicio y Salud avisan qué cuenta tiene meses vacíos y llevan a Importación.

## 1.46.0 — 2026-12-27
Todas las pantallas parten de «Libre»

Cuando falta plata hasta el próximo pago, ninguna pantalla la presenta como disponible.

### ✨ Novedades
- **Presupuesto:** la casilla naranja muestra «Libre» o lo que falta, como Inicio, y la cifra grande dice «sin gastar».
- **Avisos en pantalla:** Por venir, Proyección y Salud dicen arriba cuánto falta.

### 🐛 Correcciones
- **Aviso de día de pago:** usa «Libre».
- **Desglose de Libre:** las filas suman el total.
- **Deudas:** el desembolso de un préstamo a cuotas ya no se suma otra vez a lo que debes.

## 1.45.4 — 2026-12-27
Observaciones de la revisión sin repeticiones

Las observaciones de la revisión mensual ahora las decide la app, como los pasos: la IA solo las redacta.

### 🐛 Correcciones
- **Sin repetir:** los intereses del préstamo salen solo en el concepto del mes.
- **Sin suposiciones:** ya no aparecen observaciones que la IA sacaba por su cuenta.

## 1.45.3 — 2026-12-27
Análisis dice lo mismo que Inicio

Mientras el periodo está en curso, Análisis muestra el «Libre» de Inicio en vez de lo que quedaba de los presupuestos.

### 🐛 Correcciones
- **Sin plata que no hay:** la casilla, la tarjeta semanal y el resumen ya no ofrecen «disponible para gastar» cuando falta dinero hasta el próximo pago.
- **En Inicio:** la línea del presupuesto dice «Presupuesto sin gastar», no «Disponible para gastar».
- **Sin repetir:** la revisión mensual cuenta los intereses del préstamo solo en el concepto.

## 1.45.2 — 2026-12-27
Tus deudas con su nombre en la revisión mensual

La revisión muestra el nombre de cada deuda en tu pantalla, aunque a la IA solo le llega «Deuda 1».

### 🐛 Correcciones
- **Nombres a la vista:** donde decía «Deuda 1» ahora aparece el nombre que le pusiste. El nombre sigue sin salir del servidor.
- **Menos repetición:** si tienes un préstamo, el concepto del mes explica cuánto cuestan sus intereses en vez de repetir lo que falta.

## 1.45.1 — 2026-12-27
La revisión mensual responde en segundos

Con Cloudflare, el modelo por defecto ahora piensa menos antes de responder y tarda unas tres veces menos.

### 🐛 Correcciones
- **Menos espera:** el botón avisa de que puede tardar hasta un minuto, y una respuesta lenta que no sirve ya no se pide otra vez.
- **Fallos visibles:** las esperas agotadas y las respuestas mal formadas quedan en el registro del servidor.

## 1.45.0 — 2026-12-27
Respuestas de la IA claras y que no contradicen a Inicio

La revisión mensual y el resumen ahora hablan de tu plata como lo hace el resto de Arca: las cifras las calcula y las escribe la app, y la IA solo las explica en palabras sencillas.

### ✨ Novedades
- **Pasos concretos:** qué hacer, cuánto y antes de qué fecha, en orden: primero lo que falta, luego las deudas, el colchón y los gastos.
- **Un concepto con tu propio ejemplo**, explicado sin palabras de banco.

### 🐛 Correcciones
- La revisión usa el mismo *Libre* de Inicio. Si falta plata, lo dice primero y no te pide ahorrar ni abonar de más.
- Los montos salen como en el resto de la app (por ejemplo `$10.453.000`), y una respuesta con cifras que no estaban en tus datos se descarta y se vuelve a pedir.
- Ya no aparecen porcentajes enormes cuando antes casi no gastabas en algo; se dice en palabras.
- Un mes que no ha terminado se presenta como tal y no se compara con meses completos.
- Las deudas se llaman *Deuda 1 (préstamo)* en tu idioma.
- Las revisiones y los resúmenes escritos antes no se vuelven a mostrar; genéralos de nuevo.

## 1.44.1 — 2026-12-27
Botones y opciones que ya no se cortan

### 🐛 Correcciones
- En Ajustes › IA los proveedores ya no aparecen cortados ni encimados, también con letra grande.
- Las esquinas y sombras que una pantalla pide para un componente ahora sí se aplican.

## 1.44.0 — 2026-12-27
Cloudflare Workers AI como proveedor de IA

Ahora puedes usar Cloudflare Workers AI en Ajustes › IA, con tu propia cuenta: escribes el Account ID y un token de API, eliges el modelo y pruebas la conexión.

### ✨ Novedades
- **Nuevo proveedor:** dos modelos para elegir, gpt-oss-120b (el predeterminado) y llama-3.3-70b. El token se guarda en tu servidor y no vuelve al navegador.
- **Privacidad:** es un servicio en la nube, así que las funciones que envían nombres de comercios empiezan apagadas, también si vienes de otro proveedor. Cloudflare declara que no entrena con tu contenido.
- **Cuota gratis:** el plan gratuito permite 10.000 neurons al día. Si se agotan, Arca te lo dice y te indica que se renuevan a las 00:00 UTC.

## 1.43.0 — 2026-12-27
Dinero con personas, préstamos y retiros en efectivo

Ahora puedes decir en palabras claras qué pasó con la plata que enviaste o recibiste de amigos y familia, llevar préstamos sin ensuciar tus gastos ni ingresos, y no perder de vista lo que sacas del cajero.

### ✨ Novedades
- **Opciones claras según si entra o sale plata**, en Revisar, en «Por destinatario» y en el detalle de cada movimiento:
  - Si sale: *Gasto* · *Regalo o apoyo a alguien* · *Se lo presté a alguien* · *Estoy pagando lo que debía* · *Solo cambió de cuenta*.
  - Si entra: *Ingreso* · *Me lo regalaron o enviaron* · *Me devolvieron un préstamo* · *Me prestaron* · *Me devolvieron su parte de un gasto* · *Solo cambió de cuenta*.
- **Préstamos con personas en Deudas:** basta escribir el nombre. La persona queda en *Te deben* o en tus deudas, con lo que falta y el historial, y cada devolución baja el saldo. No cuentan como gasto ni como ingreso.
- **Regalos y apoyo aparte del sueldo:** categorías nuevas *Apoyo a amigos* (gasto) y *Regalos y apoyo recibidos* (ingreso que no es sueldo). En «Por destinatario» puedes pedir que se recuerde para esa persona; viene apagado y nunca aplica a préstamos.
- **Retiros en efectivo:** elige *En qué lo gasté* (una categoría o varias) o *Lo tengo en efectivo*, que lo pasa a tu cuenta de efectivo y la crea si no existe.
- **Deshacer:** desde el detalle, *No fue entre mis cuentas* (o *Cambiar qué fue*) revierte la marca, borra la contrapartida creada y deja el movimiento listo para clasificar.

### 🐛 Correcciones
- Al importar varios extractos de Nequi a la vez también se guarda el número de celular en la cuenta, si no tiene ninguno y no choca con otro dato.
- En pantallas pequeñas, *Te deben* ya muestra el nombre de la persona.

## 1.42.1 — 2026-12-27
La app cabe mejor en el teléfono

Corrige pantallas que se veían apretadas o cortadas, sobre todo en teléfonos angostos o con letra grande.

### 🐛 Correcciones
- Los títulos ya no se cortan: Importar, «Necesita una categoría» y los diálogos, donde el botón de cerrar tapaba el texto.
- En las listas (Actividad reciente, cuentas, recurrentes, notificaciones, deudas, metas) los nombres largos bajan de línea y el monto pasa abajo cuando no cabe.
- Al clasificar de uno en uno, los botones «Saltar» y «Guardar y siguiente» reemplazan la barra inferior en vez de montarse sobre ella.
- La invitación de día de pago y las notas de versión ya no quedan en una columna de una palabra.
- Los pesos colombianos se muestran siempre sin centavos.
- Cierre de mes, Análisis, Metas, Deudas y Por venir ya no se desplazan hacia los lados.

## 1.42.0 — 2026-12-26
Importación de extractos de Nequi

Ahora puedes subir tus extractos mensuales PDF de Nequi (protegidos con contraseña o no, uno o varios a la vez) en la misma pantalla de Importar, con el mismo historial de archivos originales, detección de duplicados y deshacer.

### ✨ Novedades
- **Extractos de Nequi en Importar:** lee el resumen (saldo anterior, abonos, cargos y saldo actual), detecta el orden de los movimientos por el saldo corrido (más antiguos o más recientes primero), maneja cabeceras repetidas y descripciones largas en varias líneas, avisa sin descartar filas si algo no cuadra y guarda el saldo actual como saldo informado por el banco.
- **Cruce prudente de recargas desde Bancolombia:** una «Recarga desde Bancolombia» (o una fila con el nombre del titular) solo se toma como movimiento propio cuando coincide con una salida en una cuenta Bancolombia del hogar (mismo monto, dentro de 10 minutos si ambos lados traen hora o ±1 día si solo traen fecha, dando prioridad al número de cuenta o a los últimos cuatro dígitos guardados en «Otros nombres», y dejando los empates sin decidir).
- **Decisión rápida y en bloque:** las recargas sin pareja no cuentan como ingreso ni como gasto hasta que decidas (el saldo ya queda bien). En Revisar puedes seleccionarlas todas o por separado y elegir «Es mi plata, desde mi Bancolombia», «Me la envió otra persona» o «Es una devolución o préstamo». Si después llega un extracto o alerta que coincide con una recarga aún sin decidir, se emparejan solos sin tocar lo que ya decidiste.
- **Dos cuentas Nequi sin mezclar:** una transferencia de Bancolombia que nombra la cuenta Nequi de otra persona del hogar no se empareja con las recargas de esta cuenta. Al importar un extracto de Nequi cuya cuenta aún no tiene otros nombres, puedes escribir sus últimos cuatro dígitos para guardarlos allí.
- **Comercios limpios y vista por destinatario:** los envíos, pagos QR Bre-B, compras y recibos toman al destinatario como comercio para recordar categoría y etiqueta «Para». En Revisar tienes la vista «Por destinatario» para clasificar y etiquetar varios movimientos juntos en un toque. Los envíos sin patrón que coinciden en monto y fecha con un recibo recurrente se enlazan solos; los retiros en cajero siguen tratándose como gasto normal y los intereses como ingreso.

## 1.41.1 — 2026-12-26
Etiquetas mejor repartidas y gráfica sin saltos

### 🐛 Correcciones
- Un cargo de una suscripción con otro monto toma la misma etiqueta que los demás cargos de ese comercio.
- Las categorías que nombran a una persona (por ejemplo «Plata libre de …») se etiquetan solas a esa persona.
- En Análisis › Por persona, cambiar la gráfica (apilado, agrupado, 6 o 12 meses) ya no te lleva arriba.

## 1.41.0 — 2026-12-26
Asistente de día de pago en una sola pantalla

### ✨ Novedades
- **Planifica cada pago en una sola pantalla (`/payday`):** cuando llega tu sueldo, ves paso a paso lo que tienes en tus cuentas, los recibos y cuotas comprometidos hasta el próximo pago (agrupados en Hogar, Apoyo a la familia, Suscripciones, Deudas y Otros), tus presupuestos del día a día con el promedio de los últimos 3 meses, cuánto apartar para tu colchón de emergencia y si quieres hacer un abono extra a la deuda con mayor tasa (mostrando meses e intereses ahorrados).
- **Una sola cifra de «Libre» en toda la app:** al confirmar el plan, lo pendiente del colchón y del abono extra se reserva en el mismo cálculo de «Libre hasta el próximo pago» que usan Inicio, el editor de Presupuesto y el asistente. En cuanto haces la transferencia de ahorro o el abono a la deuda, esa reserva se libera para no restar el dinero dos veces. Sin plan guardado, las cifras siguen exactamente iguales.
- **Cuando el dinero no alcanza:** si el ciclo queda en negativo, el asistente te dice cuánto falta en palabras claras, sugiere cero para colchón y extra, y te muestra opciones concretas de tus propios datos (suscripciones que podrías pausar y presupuestos por encima de su promedio de 3 meses).
- **Ciclos largos y ajuste solo para este ciclo:** avisa cuando un ciclo dura más de 31 días y permite ajustar los límites solo para el mes que financia ese sueldo sin tocar tus presupuestos habituales.
- **Entradas claras:** tarjeta en Inicio cuando llega un nuevo sueldo sin plan, resumen compacto de progreso (hechos / pendientes) cuando ya confirmaste el plan, enlace permanente desde Plan › Presupuesto y notificación de día de pago apuntando directo al asistente. Confirmar nunca mueve dinero ni crea metas automáticas.
- En «Día a día», las categorías que ya pagan tus recibos o préstamos no ofrecen «Usar promedio», para no apartar ese dinero dos veces.

## 1.40.1 — 2026-12-26
«Para quién» también en tus gastos de antes

Las etiquetas ya no empiezan vacías: se aplican a los gastos que ya tenías y puedes repartir el resto en pocos toques.

### 🏷️ Etiquetas
- **Lo anterior queda etiquetado:** al actualizar, los gastos ya registrados toman la etiqueta de su recurrente y, si no hay otra regla, la etiqueta por defecto. Lo que elegiste o quitaste a mano no cambia.
- **Cambiar la etiqueta de un recurrente** ahora actualiza también sus gastos anteriores.
- **Etiqueta por defecto:** empieza siendo la del hogar. Puedes cambiarla o quitarla en Ajustes, junto a las etiquetas.
- **Etiqueta por categoría:** opcional, desde la categoría o desde la vista de asignar.
- **Asignar lo que falta:** en Análisis › Por persona, agrupa por comercio o categoría y asigna el grupo entero con un toque, con opción de deshacer.

### 🐛 Correcciones
- El historial de nómina ya no se sale de la pantalla en el celular, tampoco con varios años.

## 1.40.0 — 2026-12-26
Cuentas más claras, sin cobros contados dos veces y mejor vista en celular

### 🐛 Correcciones de cifras
- **Tarjetas sin duplicar en próximos pagos y notificaciones:** si una tarjeta de crédito también está anotada en Deudas (enlazada o con el mismo nombre), su cuota ya no aparece dos veces.
- **Pago de tarjeta fuera del gasto semanal:** el gráfico «Semana a semana» de Análisis ya no cuenta el pago de tu propia tarjeta como un gasto nuevo, porque las compras ya contaron.
- **Tendencias sin sueldo doble:** cuando el sueldo de fin de mes corresponde al mes siguiente, ya no se suma también al mes actual mientras está pendiente.
- **Subtotales diarios reales en Actividad:** cuando un gasto tiene un «monto corregido» y además un reembolso registrado ese mismo día, el subtotal del día suma los montos reales del banco para no descontar el reembolso dos veces.
- **Reembolsos fuera de «Necesita revisión»:** un pago compartido marcado como reembolso ya no pide categoría.
- **Tasa de ahorro en la revisión mensual:** ahora calcula `(ingresos − gastos) / ingresos`, igual que Salud financiera. El dinero movido a cuentas de ahorro pasa a llamarse «apartado» (`setAside`) para no confundir a la IA ni a ti.
- **Salud financiera respeta el modo «excluir recurrentes»:** el cumplimiento del presupuesto ya descuenta los recibos recurrentes cuando tienes activada esa opción.
- **Salud financiera no duplica tarjetas en deudas:** ahora aplica la misma regla que Deudas para no sumar dos veces una tarjeta de crédito al porcentaje de deuda.

### ✨ Más claridad para empezar
- **Tres palabras distintas para tres ideas distintas:** «Apartado» para el dinero movido a cuentas o categorías de ahorro (Inicio, Análisis, Tendencias y Revisión mensual), «Te queda por mes» para lo que sobra en Tendencias y «ahorrar (ingresos menos gastos)» en Salud financiera.
- **Cada cifra dice qué mide y qué fechas cubre:** el colchón de emergencia aclara si usa gastos totales o esenciales; los distintos totales de recibos indican si son sin pagar, del presupuesto o todos los del mes; «Libre» y «Disponible para gastar» muestran su rango de fechas; Presupuesto distingue ingresos planeados de los recibidos en Inicio; Flujo de caja aclara que usa la fecha real del banco y no el mes que financia.
- **Salud financiera consistente:** el mes actual en el gráfico y la tabla muestra siempre el mismo puntaje en vivo que la tarjeta principal, y la tarjeta de presupuesto aclara que mide solo meses cerrados.
- **Inicio más despejado:** la tarjeta «Para revisar» pasa debajo de la cifra principal y empieza compacta cuando hay más de dos avisos.
- **Ajustes y campana accesibles desde el celular:** en las demás pantallas principales aparecen arriba sin sobrecargar la barra inferior.
- **Sin desbordes ni botones ocultos:** el botón para mover dinero en Presupuesto se ajusta en pantallas de 1280 px, los títulos de Salud ya no se parten letra por letra, el teclado del PIN cabe en celulares de 390 px y el botón «Empezar» de la bienvenida queda siempre visible con una línea que avisa si hay más contenido arriba.
- **Portada de inicio de sesión corregida:** «Conoce cuánto puedes gastar. Cada día.» en lugar de «Sabe cuánto puedes gastar».

## 1.39.0 — 2026-12-26
Etiquetas «Para» para repartir gastos entre personas y el hogar

### ✨ Novedades
- **Etiquetas «Para» editables en Ajustes › Etiquetas «Para»:** añade, renombra, reordena o elimina etiquetas (nombre y color) para indicar para quién es cada gasto. Se siembra únicamente una etiqueta genérica inicial («Hogar» / «Household» / «Huishouden»). Al eliminar una etiqueta, sus movimientos, divisiones y gastos recurrentes quedan sin asignar sin borrar ningún dato.
- **Totalmente informativo:** los presupuestos, saldos, deudas, categorías, dinero libre, pronósticos y totales de Resumen calculan exactamente igual que antes.
- **Divisiones con etiqueta propia:** cada parte de un movimiento dividido puede llevar su propia etiqueta; si no se elige una, hereda la del movimiento.
- **Etiquetado automático sin esfuerzo extra:** un gasto nuevo (manual, importación o alerta bancaria) toma primero la etiqueta de su gasto recurrente y, si no tiene, la última etiqueta que elegiste manualmente para ese comercio. Nunca sobrescribe una etiqueta elegida por ti y limpiar una etiqueta a mano se respeta siempre. Al etiquetar un movimiento ligado a un recurrente, el detalle ofrece recordarla en ese recurrente.
- **Controles rápidos en móvil y escritorio:** chips opcionales al añadir un gasto y en Necesita revisión (nunca obligatorios), filtro y chip visible en cada fila de Actividad, asignación masiva y selector en el panel de detalle.
- **Nueva pestaña «Por persona» en Análisis:** gasto por etiqueta del mes financiero elegido con porcentaje y variación frente al mes anterior, vista mensual de los últimos 6 o 12 meses (apilada o agrupada) reutilizando el sistema de gráficos SVG y tokens Clear, categorías principales con enlace a los movimientos filtrados y bloque «Sin asignar» con acceso directo para asignar gastos.

## 1.38.1 — 2026-12-26
Menos avisos de gasto inusual

### 🐛 Correcciones
- Un gasto se marca como inusual solo si es al menos 3 veces lo habitual **y** mayor que cualquier pago anterior en ese comercio (o categoría). Antes bastaba con el doble, y cualquier mercado grande avisaba.

## 1.38.0 — 2026-12-25
Revisión mensual con IA opcional (solo agregados) y OpenCode Go

### ✨ Novedades
- **OpenCode Go en Ajustes › IA** como proveedor remoto sobre el cliente compatible con OpenAI (`https://opencode.ai/zen/go/v1/chat/completions`), con clave Bearer guardada en el servidor, cabecera `x-opencode-session` estable por instalación (o aleatoria por solicitud) y `User-Agent` genérico `arca/<versión>` enviados únicamente a `opencode.ai`. Sugiere solo modelos con retención cero de datos (`zdr`), chat completions y salida estructurada (`hy4-flash` por defecto, `glm-5.3-flash`, `deepseek-v4.1-flash`) y explica por qué.
- **Avisos de privacidad y switches por función (`ai_feature_<key>`):** Ajustes › IA indica con claridad cuando los datos salen del servidor (Google Gemini, OpenCode Go o URL pública en Servidor local) y muestra un interruptor propio para cada función (`categories`, `summary`, `monthlyReview`) detallando qué envía. Las funciones que envían nombres de comercios empiezan apagadas por defecto con proveedores remotos. **Cambio para hogares que ya usaban Google Gemini:** las sugerencias de categoría y los resúmenes de período quedan desactivados tras actualizar hasta que vuelvas a activarlos en Ajustes › IA. Al cambiar de un proveedor local a uno remoto, esos interruptores también se restablecen para pedir confirmación explícita.
- **Revisión mensual con IA opcional** en Análisis / Informes (enlazada desde Cierre de mes con `#monthly-review`): muestra siempre los números propios de Arca (ingresos, gastos, ahorro, compromisos fijos, dinero libre, colchón de ahorro, anomalías pendientes y leyenda local de deudas). El botón «Ver qué se enviará» enseña el JSON exacto antes del primer envío y en cualquier momento. Solo se envía al pulsar «Generar revisión» (o «Regenerar»), se guarda en caché por mes, valida la respuesta contra un esquema y muestra errores claros ante cuota (429), falta de clave o tiempo de espera agotado. Aclara que es solo orientación, no asesoría financiera profesional.
- **Privacidad estricta en el payload:** solo agregados. Nunca incluye nombres de comercios, descripciones, notas, números de cuenta o tarjeta, bancos, personas, deudas ni metas. Las categorías creadas o renombradas por ti salen como marcadores neutros (`Own category 1`, …) y se restauran localmente al mostrar la respuesta; las deudas se envían como `Debt 1 (loan|credit card)`.

## 1.37.0 — 2026-12-25
Aprende conceptos de dinero con tus propios números

### ✨ Novedades
- Tarjeta desplegable y no intrusiva «¿Qué significa esto?» (`ConceptCard`), una sola por pantalla y solo cuando tus datos hacen relevante el concepto, con botón «Entendido» que guarda el descarte en tu cuenta reutilizando el sistema de consejos existente (`TIP_IDS` en `users.guide_state`). Se puede volver a ver desde Ajustes › Ayuda («Mostrar de nuevo todos los consejos y recorridos») y respeta el interruptor de Consejos, el modo privacidad (`<MoneyText>`) y la moneda configurada.
- Siete conceptos deterministas (`src/lib/money-concepts.ts`) explicados en lenguaje claro en español, inglés y neerlandés usando los cálculos propios de la app:
  - **Colchón de emergencia** en Salud financiera y Metas (meses cubiertos de gastos esenciales —o gastos totales si aún no hay categorías marcadas— y cuánto falta para la referencia de 6 meses).
  - **Ritmo de gasto** en Presupuesto (cuando vas por delante del ritmo parejo o superaste el presupuesto, separando pagos fijos del gasto diario).
  - **Compromisos fijos frente a ingresos** en Presupuesto (qué porcentaje del ingreso ya está comprometido).
  - **Pagar el total vs. el mínimo** en Deudas (saldo pendiente que genera intereses e interés estimado del primer mes cuando la tarjeta tiene tasa guardada).
  - **Cómo se reparte tu cuota** en Deudas (interés frente a capital en la próxima cuota y cuánto tiempo e interés ahorra un pequeño pago extra según el simulador).
  - **Tasa efectiva anual vs. mensual** en Costo de tarjeta/préstamo y Deudas (diferencia por interés compuesto frente a multiplicar la tasa mensual por 12).
  - **Págate primero** en Inicio y Metas alrededor de la fecha de ingreso.

### 🐛 Correcciones
- Inicio y Salud financiera fijan la moneda del hogar antes de formatear los importes en el servidor, evitando que se muestren en euros cuando la app usa otra moneda.

## 1.36.0 — 2026-12-25
Arca te avisa si algo se sale de lo normal

### ✨ Novedades
- Bloque «Para revisar» en Inicio (solo visible cuando hay algo por comprobar) con tres reglas deterministas sobre los gastos recientes (últimos 30 días): posibles cobros duplicados (mismo importe, comercio/descripción y cuenta en hasta 2 días), gastos más altos de lo habitual frente al historial del comercio o de la categoría (mediana y MAD, mínimo 4 muestras previas y diferencia mínima escalada a tu propio gasto mediano) y subidas en pagos fijos o suscripciones frente a los cobros anteriores de la misma racha.
- Cada aviso explica en una frase qué se detectó y por qué puede importar, enlaza al movimiento o movimientos y tiene el botón «Está bien» para descartarlo de forma permanente (nueva tabla `anomaly_dismissals`). Los importes respetan el modo privacidad y la moneda configurada.
- Tres tipos nuevos de notificación (`possibleDoubleCharge`, `unusualAmount`, `recurringPriceRise`) con su interruptor en Ajustes › Notificaciones; se ocultan al descartarlos o cuando dejan de cumplirse, y un fallo en el cálculo nunca retira avisos existentes.
- Las comprobaciones de notificaciones también se ejecutan en segundo plano (sin frenar la respuesta ni duplicar avisos) al registrar un gasto manual, al asignar una categoría y al recibir una alerta bancaria en `/api/ingest`.

### 🐛 Correcciones
- Corregido el marcador de `home.anomalies.moreCount` en los tres idiomas (`{count}` en lugar de `{#}`) y la descripción en español de `possibleDoubleCharge` («en un plazo de dos días»).
- Los gastos de un recurrente fijo ya no generan avisos `unusualAmount` tras una subida de precio; `recurringPriceRise` incluye toda la nueva meseta en `transactionIds`, enlaza al último cobro y admite un solo cobro previo en pagos anuales con mayor historial cargado.
- `detectDoubleCharges` evita alertar pares en días distintos cuando ese gasto ya se repite habitualmente (p. ej. café o transporte diario), pero sigue alertando duplicados el mismo día salvo que también sean habituales.
- `unusualAmount` usa el importe neto en modo de gastos compartidos neto, las exclusiones de movimientos divididos se filtran en SQL (`NOT EXISTS`), los descartes se vuelven a comprobar de forma atómica antes de insertar y las comprobaciones inmediatas se agrupan con debounce (`unref`) en `POST`, `PATCH`, `DELETE /api/transactions`, `/api/ingest` y `resolveMovementAction`.

## 1.35.0 — 2026-12-25
Arca te guía mientras anotas

### ✨ Novedades
- Dos avisos nuevos en Notificaciones: una categoría avisa cuando llega al 80 % de su presupuesto del periodo (`budgetNearLimit`) y cuando lo supera (`budgetExceeded`), una vez por categoría y por periodo. Cada uno con su interruptor en Ajustes › Notificaciones y su envío por push. Las cifras salen del mismo cálculo de la página Presupuesto — el mes financiero, o la semana de lunes a domingo con un presupuesto semanal —, así que coinciden con esa página y con la pista bajo el importe al anotar un gasto.
- Al anotar un gasto con categoría, o al asignarle una en «Necesita categoría», aparece un mensaje corto con lo que le queda a esa categoría en el periodo y cuántos días faltan para que termine (o por cuánto se pasó). Ingresos, transferencias y movimientos sin categoría no dicen nada; un gasto en una subcategoría sin presupuesto propio informa del presupuesto de su categoría padre, y un gasto fuera del periodo actual, excluido de informes o reembolsado, no dice nada.

## 1.34.4 — 2026-12-25
Las tasas de los bancos se piden por partes

### 🐛 Correcciones
- El portal no respondía a la consulta agrupada. Ahora se leen las filas de las dos últimas semanas publicadas, por páginas, y el promedio se calcula en la app. El portal no publica «compra de cartera» como producto aparte: la comparación usa libre inversión y libranza.

## 1.34.3 — 2026-12-25
Las tasas de los bancos esperan lo que tarde el portal

### 🐛 Correcciones
- La consulta de tasas por banco, que corre en segundo plano, espera casi cinco minutos.

## 1.34.2 — 2026-12-25
Una subida de precio ya no se pierde

### 🐛 Correcciones
- Una suscripción que sube de precio se reconoce con el primer cobro nuevo, después de tres iguales.
- Aceptar una sugerencia sobre un recurrente que empieza más adelante respeta el valor que le habías puesto.

## 1.34.1 — 2026-12-25
Las tasas de los bancos llegan aunque el portal tarde

### 🐛 Correcciones
- La consulta de tasas por banco espera hasta 90 segundos y, si falla, se reintenta cada hora en lugar de al día siguiente.

## 1.34.0 — 2026-12-25
Tu crédito frente a lo que cobran los bancos, y nada se pierde sin conexión

### ✨ Novedades
- Deudas › ¿Cuánto me cuesta? compara la tasa de tu crédito con la promedio que cobró cada banco en las dos últimas semanas publicadas (libre inversión, compra de cartera y libranza), con cuota e intereses estimados. Fuente: Superintendencia Financiera, CC BY-SA 4.0. No es una oferta ni incluye comisiones.

### 🐛 Correcciones
- Un gasto anotado sin conexión ya no se descarta si la sesión o el PIN caducaron: queda pendiente y se envía al volver a la app.
- Borrar un movimiento es todo o nada.
- Cambiar el número de una cuenta mueve sus movimientos; si hay meses cerrados, se avisa y no cambia nada.
- Ajustes › Cuentas ya no corta el nombre del titular.

## 1.33.0 — 2026-12-25
Tus extractos importados se guardan tal como los subiste

Arca guarda ahora el archivo original de cada extracto importado (CSV o TXT del banco, PDF o XLSX de ahorros o tarjeta, y cada archivo de una importación con varios extractos) y lo lista en Ajustes › Importar, con descarga y borrado del archivo sin tocar los movimientos que añadió.

### ✨ Novedades
- Ajustes › Importar muestra los originales guardados con su cuenta, el período que cubren, cuántos movimientos añadieron y la fecha de subida. Se pueden descargar (con sesión iniciada y nombre de archivo seguro) o borrar solo el archivo; los movimientos se quedan. El borrado queda en el registro de cambios.
- El original se guarda únicamente al confirmar la importación, con los bytes exactos tal como se subieron (un PDF protegido con contraseña sigue protegido y la contraseña nunca se guarda) y deduplicado por su contenido: subir dos veces el mismo archivo deja un solo original.
- Los archivos viven en la carpeta de datos de la app (la misma que respalda la copia de /data), con un límite de 10 MB y verificación de tipo y cabecera del archivo.

### 🐛 Correcciones
- Un pago de una deuda cubre primero la cuota vencida más antigua sin pagar y solo después la siguiente.
- Textos: «Recibos antes del próximo pago» (antes «Facturas»), «Disponible por día» en el presupuesto y «salen de lo sin asignar».


## 1.32.1 — 2026-12-25
«Libre» queda solo para el dinero hasta el próximo pago

### 🐛 Correcciones
- La tarjeta de Presupuesto llama «Sin asignar» a la parte del presupuesto que no tiene categoría, para no confundirla con «Libre hasta el próximo pago».

## 1.32.0 — 2026-12-25
Lo que te queda libre hasta el próximo pago

Inicio responde cuánto dinero te queda libre hasta el próximo día de pago, con el desglose a un toque, y Plan › Presupuesto permite ajustar todos los presupuestos de categoría en una sola pantalla.

### ✨ Novedades
- Inicio muestra «Libre hasta el <fecha>»: el saldo de todas tus cuentas (tarjetas incluidas) menos los recibos antes del próximo pago (los que Pronóstico espera, los vencidos hoy o atrasados y los marcados pagados sin movimiento si su fecha es del último saldo o conciliación en adelante), menos lo que todavía queda en cada presupuesto de categoría del ciclo. Cada categoría reserva lo que le queda por encima de sus recibos pendientes; si los recibos recurrentes no cuentan en esa categoría, reserva su límite completo además de ellos. Si no alcanza, dice «Te faltan <monto>».
- Toca «Ver desglose» en la tarjeta para ver el saldo en cuentas, los recibos antes del pago, el límite, lo gastado y lo que queda de cada categoría, y el total libre. «Te queda del presupuesto» sigue como línea secundaria.
- Sin próximo día de pago conocido, Inicio se ve igual que antes.
- Plan › Presupuesto › «Editar todos»: una sola pantalla con todas las categorías (primero las que ya tienen presupuesto y luego el resto, con buscador), un campo por categoría, total en vivo y el libre resultante. Cada categoría ofrece su promedio de los últimos 3 meses en un toque. Un solo Guardar almacena todo y queda en el registro de cambios.

### 🐛 Correcciones
- Los eventos de Pronóstico llevan la categoría del recibo o del gasto agendado, para reservar por categoría sin duplicar.
- «Libre hasta el próximo pago» cuenta el gasto de hoy aunque hoy sea el día de pago y el sueldo no haya llegado, espera un sueldo atrasado hasta 10 días para mañana en lugar de saltar al mes siguiente, y toma como último pago solo ingresos de la categoría Salario.
- Las cuotas de préstamos sin recibo enlazado se atribuyen a la categoría Préstamos, y los nuevos comercios por defecto solo aplican a gastos, sin nombres de personas ni transferencias.

## 1.31.1 — 2026-12-25
El ingreso sin asignar deja de llamarse «Disponible para gastar»

### 🐛 Correcciones
- El plan del mes (Proyección) y la simulación de Deudas llaman «Sin asignar» a lo que queda del ingreso después del plan; «Disponible para gastar» queda solo para lo que falta gastar del presupuesto.

## 1.31.0 — 2026-12-24
Las cifras coinciden en todas las pantallas

### 🐛 Correcciones
- Análisis › Resumen aparta los mismos recibos que Inicio y Presupuesto (también los marcados pagados sin movimiento) y dice cuánto de lo apartado está sin registrar: lo que «queda para lo demás» es el mismo disponible para gastar.
- Patrimonio neto › Qué cambió ya no presenta el paso al saldo según el banco como deuda pagada: las deudas se comparan con la misma base y el cambio de base se muestra aparte.
- Actividad › Por venir ya no sugiere un pago que un elemento recurrente existente ya nombra, aunque esté pausado o empiece el próximo mes; reconoce prefijos de pasarela como PAYU*NETFLIX.
- Inicio distingue «Saldos de cuentas» (con las tarjetas) de «Activos» en la tarjeta de patrimonio neto, en español, inglés y neerlandés.
- Los avisos de condiciones que ya no se cumplen se retiran también si ya se habían leído.
- Los comercios derivados de «Pago a <beneficiario>» usan el beneficiario («Banco Davivienda») en lugar de «Pago A Banco», también en los ya guardados, sin tocar meses cerrados ni renombres del usuario.
- La foto diaria del patrimonio neto redondea a centavos igual que la pantalla.

## 1.30.2 — 2026-12-24
Un extracto pagado ya no anuncia cuotas ni cobros

### 🐛 Correcciones
- Si el saldo del extracto ya se pagó (también antes de registrar la tarjeta), no se muestran cuotas diferidas por venir ni un pago pendiente.
- Las compras posteriores al corte ya no se cobran en la fecha de pago de ese extracto: van al siguiente.

## 1.30.1 — 2026-12-24
El pago de la tarjeta nunca supera lo que se debe

### 🐛 Correcciones
- Tras importar el extracto, el pago próximo y las cifras de Deudas no piden más de lo que la tarjeta debe hoy, aunque algunos pagos no estén registrados como movimientos.

## 1.30.0 — 2026-12-24
Varios extractos a la vez

Arca 1.30.0 importa de una sola vez varios extractos de tarjeta (PDF) y de ahorros (XLSX), con la misma contraseña si están protegidos y sin contar dos veces lo que se repite entre meses.

### ✨ Novedades
- Ajustes › Importar: elige o suelta varios extractos a la vez. Se leen uno por uno con su progreso, la contraseña se pide una vez y se prueba en todos los PDF protegidos (nunca se guarda) y una sola revisión muestra, por archivo, la cuenta, el período o fecha de corte, los movimientos nuevos y los ya registrados, con los problemas a la vista.
- El extracto de ahorros de Bancolombia también se lee en PDF: mismas columnas, período, resumen y saldos que el XLSX, con los avisos si el saldo corriente o los totales no cuadran. Un PDF y un XLSX del mismo período se reconocen como repetidos entre sí.
- Cada archivo se puede quitar de la lista antes de confirmar. Un solo botón los importa todos, del más antiguo al más reciente; si uno falla, los demás siguen y el resultado de cada uno queda a la vista.
- Una compra diferida que aparece en varios extractos mensuales se cuenta e importa una sola vez.
- El resumen de cada extracto de tarjeta se guarda con su propia fecha de corte.
- Un solo CSV mantiene su flujo de asignar columnas como hasta ahora.

## 1.29.0 — 2026-12-24
El extracto de la tarjeta, bien aprovechado

Al importar el extracto de la tarjeta, Arca guarda su resumen y te dice lo que el banco dice que debes pagar.

### ✨ Novedades
- El pago de la tarjeta usa el extracto: pago total menos lo que hayas pagado desde el corte, en su fecha límite, con el pago mínimo a la vista. Sin extracto de ese ciclo, sigue la estimación de siempre.
- Plan › Deudas muestra en cada tarjeta el pago total, el pago mínimo, la fecha límite y las cuotas diferidas que vienen cada mes, con la fecha del extracto.
- Las compras en otra moneda guardan su valor original («VR MONEDA ORIG») y se emparejan con la alerta en dólares que ya tenías, conservando los pesos del extracto.

## 1.28.0 — 2026-12-24
El saldo de un préstamo como lo muestra el banco

Anota el «pago total» que muestra tu banco y Arca estima cada día lo que debes hoy.

### ✨ Novedades
- En el detalle de una deuda, «Saldo según el banco»: valor y fecha, con historial. Desde ese valor, Arca suma los intereses diarios y resta lo que pagues después.
- Deudas, la tarjeta de la deuda, el patrimonio y el Inicio usan esa estimación, marcada con «≈», y muestran debajo el capital del cuadro. Las cuotas, el plazo y el simulador siguen sobre el capital.

## 1.27.1 — 2026-12-24
Lo pagado por adelantado no se resta dos veces

### 🐛 Correcciones
- En «Vista del mes siguiente», lo que quedará ya no vuelve a restar una cuota o un recibo pagados antes de tiempo.

## 1.27.0 — 2026-12-24
Compras en dólares registradas desde la alerta del banco y textos consistentes

Arca 1.27.0 acepta las alertas del banco en dólares (US$), las convierte a pesos con la TRM oficial del día y muestra la conversión como valor estimado. También suma un interruptor maestro para apagar todos los recorridos y consejos, y unifica los textos del disponible para gastar y de los recibos recurrentes.

### 💵 Alertas en dólares
- Una compra en tarjeta avisada en US$ ya no se rechaza: se convierte a COP con la TRM oficial de la fecha de la compra (datos.gov.co, con caché y tiempo límite) y el movimiento guarda el monto original, la moneda y la tasa. El detalle muestra «US$ … a $ … (TRM del …), valor estimado».
- Si la TRM no se puede obtener no se adivina nada: la alerta queda rechazada de forma reintentable y sigue pendiente en el servicio de ingesta.
- Cuando el extracto de la misma compra llega después, con el monto en COP del banco (levemente distinto), se reconoce como el mismo gasto por tarjeta, fecha y nombre, y manda el monto del extracto.
- La regla queda documentada en `docs/money-semantics.md`.

### 🏦 Cuotas pagadas antes de tiempo
- Un movimiento vinculado a una deuda hasta 20 días antes del vencimiento paga esa cuota, no la del mes en que salió el dinero; un gasto que sin ambigüedad es la cuota de un préstamo (importe, fecha y nombre del prestamista) se vincula solo, y el vínculo se puede quitar en el detalle del movimiento.

### 🧭 Recorridos y consejos
- Ajustes › Ayuda suma un interruptor maestro «Recorridos y consejos» que apaga o enciende a la vez todos los recorridos de página y todos los consejos; los interruptores por tipo siguen funcionando por separado.

### ✍️ Textos
- Un solo término para el dinero disponible: «Disponible para gastar» en español (y su equivalente único en inglés y neerlandés).
- Los pagos que se repiten se llaman siempre «recibos» en español, sin alternar con «factura».
- Los mensajes ya no nombran el producto neerlandés de devoluciones: dicen «reembolso» o «refund».

## 1.26.0 — 2026-12-24
Obligaciones coherentes: cuotas sin recibo, tarjetas y sueldo ya recibido

Arca 1.26.0 reúne en una sola lista las obligaciones de cada mes y corrige las que faltaban o se anunciaban dos veces.

### 📅 Próximos y proyección
- Las cuotas de un préstamo sin recibo recurrente aparecen desde su primer mes de pago hasta que se termina, en Inicio, Actividad › Por venir, Presupuesto y la proyección. Si el préstamo ya tiene un recibo enlazado no se duplica.
- Se puede marcar pagada la cuota del préstamo o dejar de estar pendiente cuando se registra un pago en ese mes.
- Las tarjetas de crédito aparecen en Plan › Deudas como deuda revolvente derivada del saldo de la cuenta, con lo debido, el cupo, lo disponible, el día de corte y la fecha de pago; entran en «Tú debes» sin duplicarse en el patrimonio y quedan fuera del simulador de amortización.
- El pago de la tarjeta aparece en su fecha de vencimiento como obligación estimada: lo que se debía al último corte menos los pagos de tarjeta hechos desde entonces, nunca menos de cero. En la proyección combinada no mueve el total porque las compras ya descuentan la tarjeta; en el saldo de cuentas corrientes sí se descuenta.
- Un sueldo que llegó antes de su día ya no se anuncia otra vez: el calendario de Por venir, «Próximo» en Ajustes › Recurrente y las notificaciones avanzan a la fecha siguiente.

### 🔔 Notificaciones y ajustes
- Las notificaciones sin leer se retiran cuando su condición deja de cumplirse (una factura pausada, pagada o borrada, o una proyección que ya no baja de la línea). Las leídas se conservan como historial.
- El simulador de deudas empieza en 0 en lugar de un importe de la época del euro, con pasos y tope adaptados a la moneda del hogar.
- Las suscripciones que aún no empiezan muestran su importe con la nota «desde <fecha>» y se incluyen en el total de su tipo en la tarjeta Recurrentes de Proyección, igual que en Ajustes › Recurrente.

### 🛠️ Interno
- `getBillStatuses` es la fuente única de obligaciones (`recurring`, `debt`, `card`); `docs/money-semantics.md` documenta las reglas. Pruebas nuevas de cuotas, tarjetas, proyección, sueldo adelantado, notificaciones retiradas y recurrentes futuros; versión 1.26.0.

### Cuentas y pantallas
- Tipos de cuenta de Colombia: ahorros, corriente, depósito de bajo monto, tarjeta de crédito y efectivo; una cuenta sin tipo dice «Sin tipo» y el tipo aparece donde se listan o eligen cuentas.
- Textos y gráficos que se cortaban en Inicio, el calendario de Por venir, Cuentas y Patrimonio neto.

## 1.25.0 — 2026-12-24
Nóminas compartidas por el hogar, titular de cuenta y cierre solo de meses terminados

Arca 1.25.0 junta las nóminas de todo el hogar sin perder la vista por persona, marca el titular de cada cuenta y solo deja cerrar meses ya terminados.

### 🧾 Mi nómina
- Todos los miembros del hogar ven los desprendibles de todos y sus archivos originales, sin interruptor de compartir. Cada desprendible conserva su dueño: solo el dueño puede editarlo, borrarlo o adjuntar archivos.
- Las cifras (acumulado del año, evolución, tipos de documento, comparación de años y tarjetas de cesantías/prima) son por persona; el selector empieza en quien inició sesión y ofrece «Hogar (suma de todos)» como suma explícita. Con un solo miembro o una sola persona con desprendibles no aparece selector.
- Los textos de privacidad en español, inglés y neerlandés dicen que el hogar ve los desprendibles y sus archivos.

### 🏦 Cuentas
- Cada cuenta bancaria tiene un titular opcional (un miembro del hogar o cuenta conjunta sin titular), editable en el diálogo de la cuenta y visible como etiqueta en la lista de cuentas y en las tarjetas de conciliación de Cierre de mes. Es solo informativo: no filtra ni cambia permisos.
- Migración aditiva e idempotente de `banks.holder_user_id`, compatible con los disparadores de meses cerrados.

### 🔒 Cierre de mes
- Un mes que aún no ha terminado (su fin de periodo es hoy o posterior) no se puede cerrar: la página desactiva «Cerrar mes» y muestra desde qué día podrá cerrarse; la API responde 409 `month_not_ended`. La conciliación por cuenta sigue disponible.

## 1.24.1 — 2026-12-24
El PIN es de cada persona

### 🔒 Correcciones
- El código de bloqueo y su activación eran de toda la casa: ahora cada cuenta tiene el suyo. El que existía pasa al administrador; las demás cuentas empiezan sin código y lo ponen en Ajustes.

## 1.24.0 — 2026-12-24
Cierre de mes, conciliación por cuenta y bloqueo de meses cerrados

Arca 1.24.0 añade Cierre de mes: una página para revisar un mes financiero, conciliar cada cuenta con el banco y cerrarlo. Un mes cerrado queda bloqueado en la propia base de datos.

### 🔒 Cierre de mes
- Página **Cierre de mes**, accesible desde la barra lateral, el inicio en teléfono y tableta y el buscador. Trabaja sobre un mes financiero (no necesariamente el mes calendario), empieza en el mes anterior y permite cambiar de mes.
- **Lista de pendientes** con su cantidad y un enlace para arreglarlo: movimientos sin categoría o por revisar, facturas marcadas como pagadas sin movimiento, ingresos esperados que no llegaron, transferencias propias o pagos de tarjeta sin su contraparte y, si la persona tiene desprendibles, la nómina del mes que falta. La nómina es privada de cada usuario.
- **Cierre y reapertura:** cerrar pide confirmación y enumera lo pendiente; guarda quién lo cerró, cuándo y una foto de ingresos, gastos y saldo por cuenta al final del periodo. Si los totales actuales cambian después, la página lo avisa. Reabrir es explícito, pide confirmación y queda en el registro de cambios.

### 🧾 Conciliación por cuenta
- En cada cuenta se escribe el saldo que muestra el banco y su fecha; la página muestra el saldo de Arca en esa fecha con la regla de siempre, la diferencia y los movimientos de la cuenta desde la conciliación anterior cuando hay diferencia.
- En tarjetas de crédito se pide **lo que debes** y se guarda en negativo para compararlo con Arca.
- Cada conciliación se guarda con cuenta, fecha, saldo del banco, saldo de Arca, usuario y fecha de creación. Nunca crea movimientos de ajuste ni cambia saldos iniciales.

### 🛡️ Bloqueo de meses cerrados
- Disparadores SQLite bloquean crear o borrar movimientos en un mes cerrado y solo impiden actualizar fecha, monto, dirección, cuenta, categoría o mover una fila dentro o fuera del rango cuando el valor realmente cambia. Notas, comercio, enlace recurrente, alertas y meses derivados siguen pudiendo actualizarse.
- Los splits de un movimiento bloqueado tampoco se crean, cambian ni borran.
- Las rutas de la API y acciones del servidor responden **409 `month_closed`** con el aviso «Ese mes está cerrado. Reábrelo en Cierre de mes.». Las importaciones omiten las filas bloqueadas y las informan como `locked` sin perder el lote; `/api/ingest` las rechaza como `month_closed` para que la alerta siga pendiente.
- Los disparadores se instalan de forma idempotente en bases nuevas y actualizadas, después de las migraciones y rellenos de arranque; arrancar dos veces una base con un mes cerrado no los rompe.

### 🛠️ Interno
- Migración aditiva: tablas `month_closures` y `account_reconciliations`; `docs/money-semantics.md` documenta la regla del candado y la conciliación. Pruebas de los disparadores, bordes del mes financiero con día de inicio distinto de 1, reconciliación con tarjeta, cierre/reapertura, pendientes, actualización desde 1.21.0 y las rutas de API.

## 1.23.2 — 2026-12-24
El sueldo sin grupo de gasto y el próximo pago correcto

### 🐛 Correcciones
- Un ingreso ya no muestra «Gusto» ni otro grupo de gasto en su detalle.
- Si el sueldo llegó antes de su día, el detalle y el inicio anuncian el pago siguiente, no el que ya entró.

## 1.23.1 — 2026-12-24
Pausar una suscripción que aún no empieza

### 🐛 Correcciones
- Una suscripción con inicio futuro se muestra como «Aún no empieza», no como «En pausa», y ya se puede pausar.
- Lo que está en pausa no aparece en los próximos cobros ni en la proyección.

## 1.23.0 — 2026-12-24
Más formatos de desprendible: resumen, prima y vacaciones

Para cargar la historia de nómina de años anteriores.

### 📱 Mi nómina
- Lee el desprendible en forma de resumen (concepto y valor por línea), la tabla sin la columna «Concepto» y las liquidaciones de prima y de vacaciones.
- Nuevo tipo de documento: Vacaciones.

## 1.22.2 — 2026-12-24
Elegir varios desprendibles vuelve a funcionar

Al elegir archivos en "Subir desprendible" o "Adjuntar originales" no pasaba nada.

### 🐛 Correcciones
- La selección de archivos ya no se pierde antes de leerla.
- "Adjuntar originales" muestra el avance y cuántos quedaron adjuntados; una selección vacía avisa.
- La pantalla vacía de "Mi nómina" explica que un sueldo guardado registra o vincula el ingreso.

## 1.22.1 — 2026-12-24
Nómina y presupuesto sin textos cortados

Correcciones de pantalla en teléfono, tablet y portátil.

### 🐛 Correcciones
- Las tarjetas de detalle de "Mi nómina" se reparten según su propio ancho: ya no quedan cifras invisibles en tablet horizontal ni en portátil.
- "Subir desprendible" muestra su texto en teléfono y tablet, y "A mano" tiene nombre accesible.
- El aviso de gastos sin presupuesto ya no corta el título ni la frase en el teléfono.

## 1.22.0 — 2026-12-24
Nómina con historial, archivos y el ingreso del salario registrado desde el desprendible

Arca 1.22.0 completa "Mi nómina": la vista principal muestra el año en curso y los años
anteriores se recorren en un historial con comparación año con año. La subida acepta
varios PDF a la vez (la contraseña se pregunta una vez y nunca se guarda), guarda el
archivo original de cada desprendible para verlo y descargarlo desde la ficha, distingue
nómina mensual, prima, cesantías y otros pagos del mismo periodo, y registra —o vincula,
nunca duplica— el ingreso del salario con la fecha de pago, la cuenta del salario y el
mes disponible de siempre.

### 📱 Mi nómina
- **Vista por año:** la página principal muestra solo el año en curso (con sus totales y
  su evolución); el historial (`/payslips/historia`) recorre los años anteriores con sus
  totales, sus meses y una tabla que compara los años: neto, devengado, deducido,
  pensión, salud y retención en la fuente.
- **Subida en lote:** se eligen varios PDF a la vez y se revisan juntos, con estado por
  archivo (listo / pide contraseña / ya guardado / no reconocido). La contraseña de los
  PDF protegidos se pregunta una vez para toda la selección y se aplica a todos; no se
  guarda nunca. Un desprendible repetido del mismo periodo y tipo queda marcado y no se
  toca; nada se reemplaza en silencio.
- **Adjuntar el original después:** cada desprendible guarda su PDF (o una imagen) en la
  carpeta de datos, con nombre generado, servido solo con sesión al dueño (o al hogar si
  lo comparte), descargable y borrable desde la ficha; borrar el desprendible borra sus
  archivos y el respaldo de `/data` los incluye. Los guardados sin archivo se pueden
  completar en lote ("Adjuntar originales"), emparejando por periodo. La pantalla avisa
  que el archivo lleva el número de la cédula; la app nunca lo lee.

### 💰 El ingreso del salario
- Guardar un desprendible de **nómina mensual** registra el ingreso por el neto:
  categoría Salario, el ingreso recurrente del salario y la cuenta del salario (la del
  último depósito conocido, cambiable en la revisión), con la fecha de pago sugerida
  (el último día hábil del periodo) y el mes disponible de la regla de siempre: el
  salario de fin de mes paga el mes siguiente.
- Si el dinero ya llegó —una alerta del banco, el extracto o una entrada a mano con el
  mismo neto dentro de los 7 días posteriores al fin del periodo— el desprendible se
  **vincula** a ese movimiento y no se crea ninguno: el mismo dinero nunca se cuenta
  dos veces, y un movimiento que otro desprendible ya tiene no se vuelve a usar.
- Un periodo anterior al inicio de la regla del mes disponible no crea movimiento por
  defecto: la revisión lo dice y solo lo registra si se marca la casilla.
- Borrar un desprendible pregunta si se quita también el movimiento que **creó**; el que
  solo está vinculado nunca se toca. Editar un desprendible que creó el suyo mueve el
  monto y la fecha del movimiento con él.

### 📊 Tipos de documento
- Cada desprendible guarda su tipo: nómina mensual, prima, cesantías, intereses de
  cesantías u otro pago (el texto del PDF lo sugiere; se puede cambiar al revisar). El
  índice único pasa a ser por periodo **y tipo**, así que la prima del mismo periodo
  convive con el salario en vez de chocar con él, y cada tipo suma sus propios totales
  en el acumulado del año y en el historial.
- El desprendible que trae cesantías, intereses, prima o vacaciones muestra sus cifras
  en una tarjeta propia, en la revisión y en la ficha guardada.

### 🩹 Correcciones de nómina
- **Actualización desde 1.21.0:** las columnas de tipo, fecha de pago e ingreso se
  agregan antes de crear el índice único por periodo y tipo, así que una base desplegada
  arranca sin el error de columna faltante; la prueba de actualización y el smoke
  recorren ese arranque dos veces.
- **El salario no se cuenta dos veces:** una alerta del banco o un extracto que llegan
  después del desprendible reconocen el movimiento que este creó, aunque no tenga cuenta.
- **Vinculación por cuenta y evidencia:** el ingreso se empareja con la cuenta de
  salario elegida, la categoría Salario, el ítem recurrente del salario o una
  descripción de nómina; nunca con reembolsos ni transferencias. Dos candidatos exactos
  o una coincidencia cercana piden confirmación al usuario, y el preview de la subida
  muestra las mismas coincidencias.
- **Ventana y tolerancia:** cuentan los pagos desde 10 días antes del fin del periodo
  hasta 7 días después (por ejemplo el 23 o el 30) y una diferencia de hasta 1 unidad
  monetaria; una diferencia dentro del 1 % se muestra para confirmar.
- **Reemplazos y cambios de tipo:** reemplazar un desprendible por subida mueve el
  movimiento que creó; pasarlo a prima, cesantías u otro pago borra solo el movimiento
  creado y nunca el vinculado. Un neto nulo o no positivo no crea ingreso ni en cliente
  ni en servidor.
- **Tipos de documento:** la detección mira solo el título o encabezado; las menciones
  de prima, cesantías o intereses en los conceptos no reclasifican una nómina mensual y
  un documento desconocido queda como otro pago.
- **Archivos originales:** la subida normal y la subida en lote guardan el PDF después de
  guardar el desprendible, con reintento y aviso si falla; se valida el límite de 10 MB y
  los bytes mágicos. Adjuntar originales empareja por periodo y tipo, alcanza años
  anteriores y el historial muestra los archivos para ver, descargar y adjuntar. Si falla
  el borrado del archivo no se borra la fila.
- **Cuenta nula, errores y concurrencia:** "Sin cuenta" se respeta como nula; los errores
  de ingreso se muestran en pantalla; choques del índice único responden un conflicto
  controlado y el registro del ingreso es atómico ante envíos dobles. Un neto de cero se
  muestra como cero y no como guion.

### 🛠️ Interno
- Migración aditiva: columnas nuevas en `payslips` (tipo, fecha de pago, movimiento de
  ingreso y si lo creó), tabla nueva `payslip_files`, y el índice único por periodo y
  tipo (solo índices: no se reescribe ninguna fila). Las bases existentes ganan el tipo
  "nómina mensual" por defecto y no cambian de cifras.
- El parser sigue sin leer datos de identidad: ni cédula ni cuentas; solo nombres,
  fechas y cifras. Reglas documentadas en `docs/payslips.md` y en
  `docs/money-semantics.md`.

## 1.21.0 — 2026-12-24
Loans with a contracted term, debt documents, and transfers that move both accounts

Arca 1.21.0 makes Plan › Debts match the loan the bank actually gave you: a contracted
term, insurance and other charges inside the instalment, an estimated balance for today
and documents stored on the debt. A one-leg transfer can now name its other account
without counting twice when the bank's leg arrives, and two small bugs are fixed in Home's
money flow and transaction account validation.

### 📱 Screens and localisation
- Home's "Ingresos frente a gastos" chart uses compact y-axis ticks, so labels stay whole in pesos, and Home recent activity's amount column fits a figure like `+$10.453.000` at 1280px.
- Budget's "automático" bill badge no longer overlaps the amount, and tile labels such as "0 categorías" and "Fuera de categoría" wrap on phones. Wrapped labels also cover "Disponible para gastar", health card titles and payslip period dates.
- Net worth's end labels are spread apart instead of overlapping, forecast month labels read "Diciembre de 2026" instead of "Diciembre De 2026", and Spanish month-year phrases use "en" ("Libre en ene 2031", "sin deudas en ...").
- Internal `CUSTOM-<id>` account codes are never shown as an account suffix on Home or Net worth.
- Forecast's balance label says it includes every account and card; Upcoming's says it counts checking accounts only.
- The version cards are localised in the app's language with a link to Settings › About, never the English release title.
- Notifications format money with the sign before the symbol (`−$4.200.000`), and the forecast warning line is the scaled amount the Forecast screen uses, including for stored notices from before the currency fix.

### 📊 Insights and payslips
- Health and Trends measure ratios of income only in months with salary-like income; a month with a few euros of interest is not enough data and shows "Aún sin datos" instead of absurd percentages. The shared rule lives in `src/lib/income-basis.ts` and is documented in `docs/money-semantics.md`.
- Trends' "Mayores cambios" subtitle no longer leaves an empty month after "frente a".
- Payslip PDFs take the employer block, not the employee's name printed beside a NIT/C.C. label. Saved payslips can be corrected together from Mi nómina with "Corregir empleador".
- Colombian card statements add a summary interest charge only when the movements table has no line with that amount, and never add a zero charge.

### 🛡️ Debt terms and transfers
- A contracted-term debt whose capital-and-interest payment does not cover monthly interest now has an empty schedule, no months remaining, `neverPaysOff` and no final-month write-off; an elapsed term with a balance left falls back to normal amortisation.
- A manual transfer counterpart only captures a real movement that points at the source account or is uncategorised and not manually categorised, within the automatic pairer's two-day window. It never clears a category or merchant set by the user, normalises the picked account, follows account edits and disappears when the original is re-resolved to another choice.
- If saving a debt document's row fails after the upload was written, the file is removed again.

### 🏦 Debts
- **Contracted term and charges:** a debt can store a term in months and a fixed monthly amount for insurance and other charges ("seguros y otros cargos"). Only the payment minus those charges services interest and principal; charges never lower the balance. When a term is set, months remaining, payoff date, schedule, forecast and simulator all respect it, and the last instalment absorbs the rounding remainder. Debts without the new fields keep their previous figures.
- **Saldo a hoy (estimado):** the debt detail sheet shows an estimated balance today: principal plus interest accrued since the last payment date (or the balance date) at a daily rate derived from the effective annual rate. The principal is still shown, and net worth and totals keep using principal.
- **Bank payment for reconciliation:** an optional "pago total según el banco" field is shown beside the computed instalment and its difference.
- **Documents on a debt:** upload, list, view, download and delete contracts, insurance policies and statements (PDF, PNG, JPG or WEBP; up to 10 MB each; several per debt). They live under the data dir next to receipts, are served only to signed-in users with generated safe filenames, and the screen warns that they may contain ID numbers. Deleting a debt deletes its files.
- **Migration:** additive only (`term_months`, `monthly_charges`, `reported_payment` on debts and the `debt_documents` table); existing debts keep their behaviour.

### 🏠 Home money flow
- A salary received at the end of a month that funds the next one now appears on its real arrival day in the Home "Flujo de dinero" daily cash curve. Period totals still keep the funding month.

### 🔁 Transfers between own accounts
- When a card payment or transfer between own accounts has only one leg, Needs review and the transaction detail panel can pick the other account. An existing unpaired leg is paired; otherwise a generated counterpart moves the other balance. When the bank's real leg arrives by e-mail alert, CSV or statement, it replaces the counterpart and pairs the two real rows, so nothing counts twice. Marking it "not a transfer" or deleting the leg removes the counterpart.

### 🛡️ Transaction API
- `POST` and `PATCH /api/transactions` now reject an `account` that is not an existing account number (a display name used to be stored and the balance never moved). `null` stays allowed for movements without an account.

### ⚙️ Under the hood
- Shared debt maths in `src/lib/debt-terms.ts` and `src/lib/debt-rate.ts`; the counter-transfer logic lives in `src/lib/manual-transfer-counterpart.ts`.
- `docs/money-semantics.md` documents the principal-versus-estimated-balance choice, the daily accrual formula, charges and the data-dir backup rule; `README.md` and `DOCKER.md` list `debt-documents/` as part of `/data`.

## 1.20.0 — 2026-12-24
The whole app, readable at every width — and the phone answers on the spot

Arca 1.20.0 is the mobile pass the household asked for after using it on a phone:
figures in the millions of pesos are never clipped, wrapped mid-number or squeezed
out of their card at any width (phone, tablet and desktop), every destination of the
desktop app is reachable on the phone, and a tap on the tab bar answers immediately
instead of waiting on the server in silence.

### 💵 Figures at every width
- New `Amount` behaviours behind one shared component: `fit` shrinks the glyphs of a long figure to the width of its card (container-query CSS, exact figure always) and `compact` switches to the short form ("$14,9 M") in tiles too small for the whole string.
- The compact form respects the app locale: es-CO grouping for COP ("$14,9 M", "780 k") instead of the English "10.5M".
- Fixed clipping and overlap everywhere it was measured: the four home summary cards and the Insights hero tiles at 1280×900, the budget hero tiles, the activity and budget heroes, the accounts tiles, the forecast numbers, the net-worth "what changed" list (which pushed every card of the page past the screen edge), the payslip hover zones and the payslip year-to-date grid, the Trends averages and the "where the money went" table of Debts. Sentences that carry a money figure wrap now instead of being truncated ("Sin presupuesto: $2.400.000…").
- Chart labels stop colliding: the forecast's income pill clips a long payee with an ellipsis and its safety/overdraft labels yield to the annotation pills; the Trends chart's per-month money row only renders when the columns have room, and its month labels anchor to the edges instead of running past the chart.

### 🧭 Navigation on a phone
- Settings, Importación, Mi nómina and Notificaciones join "Agregar movimiento", Presupuesto and Análisis in the global search's shortcuts, so every destination of the desktop sidebar has a phone entry. The list is shared with the tab bar and the sidebar in `nav-config.ts` (PHONE_SHORTCUTS), and `tests/lib/mobile-nav.test.ts` fails when a destination loses its phone route — the "Mi nómina was missing" bug can not come back silently.
- The Insights tab row keeps its five tabs reachable on the phone; Net worth keeps its range pill in the heading.

### ⚡ Navigation without the wait
- Every main segment (Inicio, Actividad, Plan, Análisis and the rest) now has a loading boundary with a Clear-style skeleton. A dynamic route without one is never prefetched, so a tab tap used to wait for the server with nothing on screen (measured at 0.3–2.5 s to first paint under a 4× throttled CPU; now the fallback paints on tap and the page streams in behind it).
- The phone tab bar gives instant pressed feedback (the tab scales down on touch).

### ⚙️ Under the hood
- `src/components/clear/tile-amount.tsx` (the tile figure: exact while it fits, compact beyond) and `src/components/clear/page-skeleton.tsx` (the loading fallback) are new shared components; `formatCompactEur` gained the locale argument the rest of the money formatting already had.

## 1.19.0 — 2026-12-23
Add a transaction straight from a bank alert

Arca 1.19.0 turns a bank e-mail alert into a pre-filled form. On the add-transaction
screen, a screenshot of the alert (or its pasted text) is read on the spot — entirely
on the server, no cloud service and no AI server needed — and the amount, date,
direction, merchant, account and category land in the form for you to confirm. Nothing
is ever saved by itself, and an alert that seems to be already recorded says so. Bank
alert forwarders can now also say "this one is payroll", so it is counted as income and
funds the next month by the same rule as every salary.

### 🏦 Alert capture
- "Capture alert" on the add-transaction screen reads a screenshot (PNG, JPG or WEBP up to 10 MB, one at a time) or the pasted text of a bank alert. It only pre-fills the form — the save is still yours.
- The known Bancolombia wordings are read by fixed patterns (a payroll credit, a transfer in, a card purchase with T.Cred or T.Deb); any other text falls back to the largest money amount, and a date only when there is exactly one. The direction is left to you when the text doesn't say it.
- The OCR runs locally in the app: tesseract.js with the Spanish and English language models bundled in the image. No cloud service, no network at runtime, and the picture is never stored — only its parsed fields come back. The AI receipt scan (Settings › AI) is untouched.
- If a transaction with the same amount, date and direction already exists, the dialog warns before you confirm.
- Texts in English, Spanish and Dutch.

### 🏛️ For alert forwarders (POST /api/ingest)
- An alert can now carry `incomeType: "salary"` (only together with `direction: "income"`). The movement is filed under the household's Salary category — unless a rule of the household says otherwise — so it counts as income and the funds-month rule applies, exactly like a salary you add by hand. Any other value, or one on a money-out alert, is refused the same way as any other invalid field.

### ⚙️ Under the hood
- The alert reader lives in `src/lib/alert-text.ts` (pure text patterns, unit-tested byte for byte) and the OCR in `src/lib/alert-ocr.ts`; `POST /api/transactions/parse-alert` glues them together. The language models (`ocr/traineddata`) and the OCR worker files ship inside the Docker image; the smoke test reads a real screenshot through the standalone build to prove it.

## 1.18.0 — 2026-12-23
The salary is the next month's money

Arca 1.18.0 counts the salary paid in the last days of the month in the month it pays
for, not the one it arrived in. The screens say where it counts, and you can move it
when it was not so. Your database is backed up before the first start, as with every
new version; nothing about stored movements changes by itself.

### 💰 When the money counts
- A salary or benefit received in the last five days of the month counts in the next month — a payroll that lands on the last weekend starts counting from the Friday before. Home, Activity, Budget, every Insights tab and the totals agree on it.
- The rule has a beginning: the first start with this version marks the day it moves in, and it never rewrites the money received before it. Editing a rule, a recurring item or a category can no longer move historical income.
- Two people can be paid on different schedules: every recurring income item can choose automatic, same month or next month, and the movements it matches follow.
- Any income movement can be moved by hand ("Disponible en" in the detail panel, and the add form shows where it will count). The detail panel now says so in automatic mode too ("January · automatic"), and a hand-pick can be undone from Settings › Data health › Recent changes. What you set by hand never moves again; what was automatic follows date, category and the recurring link.
- An own-month pick keeps its day: a 5 December income moved to December still counts on the 5th, and with a financial month that starts late the day falls where the money really arrived.
- The activity list shows exactly the movements of the period, whatever day the financial month starts on; a salary of the previous period no longer leaks into the list.
- The activity list keeps showing a salary received in the month even when its money counts in the next one, with an "In January" label; a month also shows salary money received the month before. And it shows exactly the movements of the period, whatever day the financial month starts on: a salary of the previous period no longer leaks into the list.
- An expected salary that has not arrived says so ("pending, not yet available") and is never counted.
- The day-by-day charts are cash: Home's money flow and Insights' daily income place income on the day it arrived, while the month totals keep the month its money is available in.
- Settings › Financial month has a new panel for how many days count as "the last days of the month" (0 to 10) and the weekend rollback. Turning the rule off brings the automatic movements back to their own month. Everything else — balances, cash flow, forecast, savings — keeps counting by the real date.
- The payday check-in finds a salary paid at the end of the month before and reports the day it really arrived.

### ⚙️ Under the hood
- A new column `funds_month` on transactions (income only) and a per-item choice on recurring items, added on first start like every column; nothing is backfilled. The API validates the funds month (income only, with its "set by hand" flag) and answers with the recalculated row.

## 1.17.0 — 2026-12-23
Your own money, borrowed money and money that is really yours to spend

Arca 1.17.0 tells money that only changes places from money earned or spent. Your database is backed up before the first start, as with every new version; what the first start changes in stored movements is in Settings › Data health › Recent changes, with an Undo.

### 🔁 Money between your own accounts
- Card payments, cash advances and wallet top-ups are recognised by what Colombian banks call them, from an e-mail alert or a statement, whichever side arrives first. They count as neither income nor spending.
- A transfer that names somebody else, or a phone or account number that isn't yours, is never taken for one of yours, not even through a bank you have an account at. Paying a shop or a person through your own wallet is spending. When in doubt, Arca counts the money or asks you.
- A shop on your card statement whose name starts with PAGO is a purchase, not a card payment.
- The money of a cash advance is borrowed: it is not income where it lands and not spending on the card. Its fee and its interest are spending.
- Movements stored by earlier versions are read again once: only the ones without a category that nobody edited, and transfers to other people that were hidden. An undo stays undone.
- An everyday account of type Savings works like a checking account. Turn on "Money in here is set aside" in the account you really save in.
- An alert about a movement your statement already brought no longer adds it twice, nor does the bank's row for a bill you recorded by hand without an account.

### 📝 What happened to the money, and why
- Needs a category also asks what a movement did when it was neither earned nor spent: between your own accounts, a card payment, a loan received or a debt repayment. Link the debt it belongs to and write what it was for.
- A debt shows what happened to its money: what came in and every payment, with your notes. A movement shows its debt and its note.
- Paying a debt back counts under commitments, not as day-to-day spending.

### 📊 The same figures everywhere
- The category and merchant details, the lists in Settings and the category filter of Insights count the same movements too, each part of a split one under its own category.
- Income, spent, saved and what pays debts are the same number on Home, Activity, Budget, Goals and every Insights tab, also when shared costs count only your part.
- Money that comes in without a category no longer counts as income. Home shows it apart until you say what it was; a recurring salary still counts by itself.
- **Saved** is what you put aside, net, on every screen. Insights › Overview used to show income minus spending under that name.
- Marking a bill as paid no longer frees its money when no movement shows the payment: it stays set aside, and Arca offers to record the movement.
- Settings › Data health lists the money your figures can't be sure about: unexplained movements, transfers with one side, own money that still counts and paid bills without a movement.

## 1.16.0 — 2026-12-23
Node 26 and current libraries

Arca 1.16.0 looks and works the same. It moves the app to the current long-term version of Node and brings its libraries up to date. Your database is backed up before the first start, as with every new version.

### 🔒 Security
- Next.js 16.5 closes several published vulnerabilities, among them in image handling and in redirects after a form is sent.

### ⚙️ Under the hood
- The container runs on Node 26 instead of Node 22, on Google's distroless image: Node and its libraries, with no shell and no system tools. `docker exec … sh` no longer works; `docker exec … node` does.
- Stopping the container closes the database, so its folder is left with one complete `finance.db`.
- SQLite is now 3.54. Its driver comes ready to use, so installing Arca from source no longer downloads or compiles it.
- React, the animations, the push notifications and the brand icons use their current versions. The OpenAI and WhatsApp icons have newer artwork.

## 1.15.0 — 2026-12-23
Safer sign-in, lighter pages and a container without root

Arca 1.15.0 hardens the app and moves the project to pnpm.

### 🔒 Security
- After signing in you can only be sent to a page of the app, and repeated wrong passwords for an email are refused for a while.
- Security headers are sent with every page, and the container runs as an unprivileged user. An existing data volume must be owned by uid 1000.

### ⚡ Performance and fixes
- The sign-in and onboarding pages load only the texts they use.
- A debt's end date counts interest when the start date of its linked bill moves.

## 1.14.0 — 2026-12-22
Mi nómina: your payslips, month by month

Arca 1.14.0 adds "Mi nómina", a record of every desprendible de nómina. Upload the PDF the employer hands you, check what it read, and save it: each payslip stays with its month, with every earning and deduction it printed.

### 🧾 Uploading and reading
- Open **Payslips** from the sidebar (or search) and upload a payslip PDF. Arca reads the period, the employer, every concept line with its quantity, unit value, earned and deducted amounts, and the printed totals and net pay.
- The review screen shows all of it before anything is saved. When the printed totals or net do not add up to the concept lines, it says so; you can still save it, or fix it by hand in the entry form.
- Saving the same period twice replaces the first payslip, only after you confirm. There is also a form to type a payslip in by hand, for a PDF that refuses to be read.

### 📈 What it shows
- Month by month: every payslip with all of its earning and deduction lines.
- Evolution: pension, health, income tax withholding and net pay, month by month, in one chart.
- Year to date: totals per year, the figures your income tax return asks about.

### 🔒 Yours alone, and no more tables in your accounts
- A payslip belongs to the person who uploads it. The rest of the household sees it only when its owner turns sharing on; private by default.
- No employee ID number and no account number are stored, only the employer's name, the period and the money.
- Payroll records never create transactions and never change income, budget or reports: the salary's bank deposit is already counted there. Two new tables are added on the first start; nothing you already have changes.

## 1.13.0 — 2026-12-22
What a credit card really costs, for Colombian pesos

Arca 1.13.0 tells you what a purchase in instalments, a cash advance or a balance transfer ends up costing before you do it. It only shows when your currency is the Colombian peso.

### 💳 What will it cost me?
- Open it from **Plan → Debts** or from a credit card in **Settings → Accounts**. Pick the card, the amount, the instalments and the date, and for a cash advance where you do it.
- The answer: the instalment, the total interest, the fee, what you end up paying, how much that is on top, and how it compares with paying in 1 instalment.
- Every card keeps its own **rates and fees**, as E.A. or monthly: purchases in 1 instalment, in more, advances, balance transfer and late payment, the advance fee per channel and the monthly fee.
- The result is an estimate. No bank's exact method is confirmed, so each card can use an equal instalment or equal principal.

### ⚖️ Usury rate
- Once a month the server asks datos.gov.co for Colombia's certified consumer rate and works out the usury rate. You get a warning when a card rate is above it, or when the last known rate is older than 45 days. If a request fails, the last good rate stays, with its dates.
- The request carries nothing of yours. **Settings → About** lists it; `RATE_REFERENCE_DISABLED=1` switches it off.

### 🐳 Installing and updating
One new table for the card rates, added on the first start. Nothing you already have changes.

As always: Arca backs the database up before the first start on a new version.

## 1.12.0 — 2026-12-22
Bills whose amount changes every month

Arca 1.12.0 lets a recurring item have a fixed or a variable amount, so an energy or water bill no longer needs a made-up figure. Items you already have stay fixed and keep every value.

### 🔁 Recurring items
- **Fixed or Variable**, next to the amount. Fixed is one amount. Variable asks only for a minimum and a maximum, and that same range recognises the payment. A new bill starts as Variable, everything else as Fixed.
- The separate match amount moved to **Advanced** and only shows for a fixed amount.
- A suggested bill whose payments move inside a range becomes a variable one when you accept it.

### 🧾 Estimates
- While a variable item isn't paid, the budget, Upcoming, the forecast, debts and reminders use the last amount paid or, before the first payment, the middle of the range. Those figures carry a **≈**.
- Once it is paid, that month counts the exact amount: the transaction's, or the one you enter when you mark it paid by hand.

### 🐳 Installing and updating
One new column on recurring items, added on the first start.

As always: Arca backs the database up before the first start on a new version.

## 1.11.0 — 2026-12-22
Debts that follow your lender, and credit cards with their own fields

Arca 1.11.0 lets a debt start its payments when your lender does, follow a rate that moves and repay in the way you agreed. Debts and accounts you already have keep every value and figure.

### 💳 Debts
- **First payment month**: pick it when the first instalment isn't due the month after the balance. The schedule, the payoff date and the reminders of linked bills start there. No interest is added for the months before it.
- **Fixed or variable rate**: **Update rate** on a debt applies a new rate from this month and leaves earlier months alone. Projections of a variable rate are marked as estimates.
- **Instalment type**: fixed, constant capital (the same principal every month, so the instalment goes down) or irregular (you log what you really paid, and projections are estimates from the minimum payment).

### 🏦 Accounts
- **Credit cards** have a credit limit instead of an overdraft limit, a statement cut-off day and a payment due day, with a reminder three days before. A limit you had saved is copied over.
- The expiry date now says that it is the plastic card's.

### 🛠️ Fixes
- The debt and account dialogs keep their width while you type, and a field reached with the keyboard no longer stays hidden behind the buttons.

### 🐳 Installing and updating
New columns on debts and accounts, added on the first start.

As always: Arca backs the database up before the first start on a new version.

## 1.10.0 — 2026-12-22
Commitments in your budget, and categories for more households

Arca 1.10.0 gives your debts a part of the budget of their own, next to needs, wants and savings, and adds the default categories that were missing. Nothing you filed, budgeted or made yourself changes.

### 🧾 Plan
- **Four parts**: needs, **commitments** (your debts), wants and savings. Your strategy keeps its split, with commitments at 0% until you give them a share under **Adjust**.
- Recurring debts, the ones suggested to you included, move from needs to commitments. A part you picked yourself stays.
- The Forecast counts debts without a bill as commitments, also under an overall budget, and no longer counts a bill twice when a category budget already pays it. Money owed to you is never a commitment.
- A bill made together with a debt someone owes you is now income.
- Budget, Trends and the Forecast judge a part on the same rounded percentage.

### 🗂️ Categories
- **New defaults**, added once: rent, building administration, home repairs, tolls, ride apps, insurance, account fees, cafés and more, with the groups **Debts**, **Family support** and **Personal money**. A category you already have under the same name, in any language, stays the only one.
- **Loans** moves to Debts, and some defaults to another part: bank fees, taxes, life insurance and the vet are needs, travel, cosmetics and massage are wants, savings and investments are savings. Only defaults you never renamed, moved or changed.
- The new rules sort what comes in from now on. A rule that matches something you filed already is left out.
- Your own list of categories can come with the install: `ARCA_EXTRA_CATEGORIES`, see DOCKER.md.

### 🔒 Security and data
- Updating never files a transaction again or changes one of your rules. Older versions could turn a short rule on a default category into a whole-word one at start-up.
- **Reset to defaults** no longer leaves the budget empty until the next start.

### 🐳 Installing and updating
No new tables or columns in this release.

As always: Arca backs the database up before the first start on a new version.

## 1.9.1 — 2026-12-14
Security updates

Arca 1.9.1 brings the framework under Arca up to date with its latest security fixes. Nothing changes in how the app looks or works.

### 🔒 Security and data
- Next.js, the framework under Arca, moved from 16.4.2 to 16.4.6. That closes seven medium advisories. One of them is in a part every Arca install has: the image optimizer could be made to process SVG files it should refuse. The other six are in features Arca doesn't use.
- The tools that test and check Arca are updated too, which closes three critical advisories. They were never part of the image, so your install was not affected.

### 🐳 Installing and updating
Image: `damianeickhoff/arca:latest` (also `1.9.1`) on Docker Hub, mirrored to `ghcr.io/damianeickhoff/arca`. On Unraid, **Check for updates** in the Docker tab. No new tables or columns in this release.

As always: Arca backs the database up before the first start on a new version.

## 1.9.0 — 2026-11-25
Your own accounts, honest totals and page tours

Arca 1.9.0 keeps money moving between your own accounts out of income and spending, matches every bill to the payment that belongs to it, gives Activity, Upcoming, Debts and Insights a cleaner layout, and shows you around each page the first time you open it.

### 💳 Accounts and transfers
- **One Accounts list** in Settings: bank accounts, savings, investments, joint accounts, credit cards, cash and possessions, grouped by type. Each row says where its balance comes from: your bank, kept by hand, or none yet.
- **The type decides what the money means.** Money to a savings or investment account counts as saved; to a checking account, card or cash it's a transfer; to a joint account you keep by hand it's household spending (money it pays back is marked paid back, not income). Saved is net on Home and in Trends, and Home says **Taken from savings** when more came out than went in.
- **Transfers are found by themselves**: the same amount leaving one imported account and arriving in another within two days. **Found in your transactions** suggests the accounts it sees, with their type, and a card top-up as another name for the bank it tops up. **Not an internal transfer** in a transaction's details overrides it.
- Every total (Home, Activity, Budget, Insights, Health, Trends, merchant details) now leaves out transfers and the transactions you excluded from reports.

### 🔁 Recurring
- **Each due date gets its own payment**: the matching charge closest to it, also just before or after payday, and one charge pays one bill. Bills due around payday no longer show as unpaid, and two subscriptions to the same payee no longer tick each other off.
- A bill due on a Saturday or Sunday moves to the Monday after, so it isn't overdue a day early.

### 🧾 Plan
- **Budget** is planned on your regular income (salary and benefits), with a notice when the budget is higher than that. The overall budget covers your bills and spending without a category; savings and income categories never count. The pace is about day-to-day spending, so bills paid early no longer mean "Spending fast".
- **Edit budget** moved to the ⋯ menu, and the month stepper shares its row with a compact Budget · Debts · Goals switch.
- **Debts**: one **Add** button for a debt or a payment. On phones, one **You owe** card and a shorter debt sheet. A linked bill counts once per paid due date, and a payment just before the balance date is no longer skipped.

### 🏠 Home and Activity
- **Safe to spend** shows only what's spent in its bar; **Money flow** goes on dotted to the end of the period with what's still expected; **Coming up** is a list.
- **Activity** opens with one black card for this month: what's left after spending, money in and out, and spending per day with the bills still to come. Period, accounts, categories and the rest sit behind one **Filters** button. Rows show the time the bank wrote down, else the account.
- **Upcoming** shows a big calendar of the month, with **Still due** beside it and a preview of next month.
- **Needs a category**: your **Most used** categories, **Edit rule** before a rule is made, and a new rule leaves earlier transactions that already have a category alone unless you pick **All**.
- On phones the tab bar shows icons only, with search as its own round button.

### 📊 Insights
- Overview states what's **spoken for** (spent so far plus the bills still due) instead of guessing where the month ends.
- A budget month is compared with the budget month before it, up to the same day; money others pay back counts toward Saved.
- Net worth and the Forecast plan share one projection.
- Period, categories and accounts sit behind one **Filters** button on Overview and Trends.

### 🏦 Bank connection
- **Import from**: pick a date in **Link accounts** and nothing older comes in. The date shows on the bank's card, where you can change or clear it. Banks still decide how far back they share.

### 👋 Tips and tours
- **Page tours**: the first time you open Home, Activity, Needs a category, Upcoming, Budget, Debts, Goals or Insights, a short tour walks you through it. Tips stay for rarer features.
- What you've seen is kept with your account, so each shows once on all your devices. **Don't show again** really turns tips off, and **Settings › Help** has a switch for each, **Replay** per tour and **Show every tip and tour again**.

### ⚙️ Settings
- Default category names follow your language: switch to Dutch and the defaults you didn't rename get their Dutch names.
- Deleting a category keeps its transactions and recurring items, without a category; **Undo** links them back.
- A card payment that only names a store number and a town no longer becomes a merchant named after the town.
- The app lock follows your theme instead of always being dark.
- The sync line in the sidebar shows a clock and the time, like "Today, 14:05".

### 📖 Guide
- A 20-second video on the start page and a guided tour at `/demo/`. The Accounts, Home, Activity, Upcoming, Recurring, Needs a category, Debts, Insights and bank connection pages follow the new features.

### 🐳 Installing and updating
Image: `damianeickhoff/arca:latest` (also `1.9.0`) on Docker Hub, mirrored to `ghcr.io/damianeickhoff/arca`. On Unraid, **Check for updates** in the Docker tab. New on start: `transfer_pair_id` and `not_transfer` columns on transactions, `match_names` on bank accounts, `account_number` and `match_names` on hand-kept accounts, `guide_state` on users and `import_from` on bank connections, all created by Arca itself. On the first start Arca also renames untouched default categories to your language, fills in missing category kinds and removes merchants it named after a town.

As always: Arca backs the database up before the first start on a new version.

## 1.8.0 — 2026-10-25
A tidier recurring list, and bills that keep up with renamed payees

Arca 1.8.0 moves paused and ended bills out of the way, never adds a bill without asking, reads a cancelled-and-restarted subscription correctly, and lets one bill match a payee's old and new name.

### 🔁 Recurring
- **Archived.** Paused bills and bills past their end date move to a collapsed **Archived** section at the bottom of Settings › Recurring, so the list, the counts and the monthly total only show what is running. A search that matches an archived bill opens the section.
- **Pausing sticks.** A paused bill used to switch itself back on when it had a start date; now it stays off until you resume it. Ended bills are no longer deleted two months after their end date: they stay in the archive with their charges.
- **Nothing is added without asking.** Well-known subscriptions found by the detector used to be added straight away; now they wait as suggestions like everything else (they are listed first). Accept, Edit or Not a bill decides.
- **Another name.** Banks sometimes rename a payee. **Add another name** under the match pattern links the old and the new name to the same bill, so no charge drops off it. The preview chart shows what all names match together. Changing a match never changes your categories, but an old name you remove stops counting as that bill's charge.
- **Smarter charges chart.** A long gap, like a subscription you stopped and started again, is a restart instead of a price change: it shows as a dashed line and no longer says the price went up. When the charges span more than one year, the years are under the bars, and the new price sits centred above its bar.

### 🔔 Notifications
- **Clear all** on the Notifications page empties the list after asking. Cleared notifications are not sent again; something new still comes in.

### 🏦 Bank connection
- Once a bank is connected, the **Import** row in the sidebar has a sync button: one click syncs every connection and tells you how many new transactions came in.

### ⚙️ Settings
- The line under a popup's title now keeps a little distance from the icon and buttons when the content scrolls under it.

### 📖 Guide
- The Recurring page covers the archive, extra match names, the charges chart and how suggestions work.

### 🐳 Installing and updating
Image: `damianeickhoff/arca:latest` (also `1.8.0`) on Docker Hub, mirrored to `ghcr.io/damianeickhoff/arca`. On Unraid, **Check for updates** in the Docker tab. New on start: `paused` and `alt_match_patterns` columns on recurring items and a `cleared_at` column on notifications, all created by Arca itself.

As always: Arca backs the database up before the first start on a new version.

## 1.7.0 — 2026-10-25
Notifications, your own AI server, and a faster Needs a category

Arca 1.7.0 tells you when a bill is due or a sync failed, also on your phone; lets you run AI on your own server instead of Google; and makes sorting transactions quicker with internal transfers, lasting AI picks and rules for several merchants at once.

### 🔔 Notifications
- A **Notifications** page under Home, with the unread count on the sidebar row and a bell in the phone header. Eight kinds, each with its own switch in Settings › **Notifications**: a bill due in the next days and one gone overdue, the forecast dipping under your warning line, the payday check-in with what is safe to spend, a bank consent about to run out, a failed sync, new transactions that came in, and a newer Arca when the update check is on.
- **Push to your phone or computer.** Turn it on per device in Settings › Notifications, send a test, remove a device again. On iPhone, add Arca to the home screen first (iOS 16.4 or newer). The text goes through your browser's push service, encrypted so it cannot read it; nothing else leaves your server.

### ✨ AI
- **Your own server.** Settings › AI has a **Google Gemini · Local server** switch. Local server takes any OpenAI-compatible server on your network (Ollama, LM Studio, llama.cpp, vLLM, LocalAI, Open WebUI): enter the address, load the model list, pick a model, test, save. One provider serves every AI feature. Answers are checked against the expected shape and asked again once when a model wanders.
- **Receipt scanning** uses the vision model of that server, set in the same place. The old `OLLAMA_HOST` and `OLLAMA_VISION_MODEL` variables still fill the fields until you save them. The scan buttons show once a vision model is set.
- Changing the provider, address, keys or models is for admins.

### 🏷️ Needs a category
- **Internal transfer** is a choice next to the categories, for the current transaction and in Worth teaching, for a transfer to an account you have not added to Arca. Those stay out of your budget like other transfers.
- **Ask AI's picks stay.** They are stored on the transaction, survive a reload and are not asked for again.
- **See what a rule will file.** The rule card has **Show the N transactions**: every match with a checkbox, untick the ones the rule should leave alone this time.
- **Several at once.** Select transactions from different merchants, give them one category and get one rule per merchant, with the matches grouped per merchant. Hold a row on your phone or Shift-click on a computer to start selecting. Activity's bulk Category does the same.
- Worth teaching stays visible while you select, and the page no longer leaves empty space beside the queue.

### 🏦 Bank connection
- **Sync log.** Every sync, automatic or by hand, is listed in Settings › Import › Bank connection with what it brought in, and a failed one with its error. Data health › Recent changes names the bank.
- Accounts linked from a bank get their **type** (Checking, Savings, Card) from the bank, with a chip in the link dialog. Accounts linked earlier get it on their next sync. A type you set yourself is never overwritten.
- Sync times are shown in your time zone.

### ⚙️ Settings
- **Import lives in Settings**, as two tabs: **CSV file** (upload, Map columns, saved profiles, recent imports) and **Bank connection** (your banks and the sync log). The Import item in the sidebar and every Import button open it; the old address still works.
- **About** shows what leaves your server with its live state per connection, and an opt-in **Check for updates** switch, off by default: on, the server asks GitHub once a day for the newest version and tells you on About and once on Home.
- **Icons.** The icon picker offers every Tabler icon, 5,093 of them, with search and category chips, under the usual suggestions. Icons now load one at a time, so the app's first download is about a third smaller.
- **Eye Care** is a new default category under Health, with rules for the usual opticians.
- Test builds say so: the `dev` image shows a **Beta** chip under the logo and lists the changes it contains on About. A release shows neither.

### 📖 Guide
- New pages for Notifications and About; the AI, Import, bank connection, Data health, Needs a category and categories pages follow the new features.

### 🐳 Installing and updating
Image: `damianeickhoff/arca:latest` (also `1.7.0`) on Docker Hub, mirrored to `ghcr.io/damianeickhoff/arca`. On Unraid, **Check for updates** in the Docker tab. New on start: the `notifications` and `push_subscriptions` tables, a `cash_account_type` column on bank connection accounts and an `ai_suggested_category_id` column on transactions, all created by Arca itself.

As always: Arca backs the database up before the first start on a new version.

## 1.6.1 — 2026-10-22
Security fixes, backups before every update, and About

Arca 1.6.1 closes three critical security holes in the framework it runs on, backs your database up before every update, and tells you inside the app what changed and what leaves your server.

### 🔒 Security and data
- Next.js, the framework under Arca, moved from 16.2.1 to 16.4.2. That closes three critical advisories (remote code execution through the image optimizer, on Windows hosts, and in generated images) and a dozen high ones (proxy bypasses, request forgery, denial of service). Update soon, even if you only run Arca at home.
- Two packages Arca never used are out of the image, which also clears the remaining audit warnings.
- **Backups.** Before the first start on a new version, Arca copies its database to `backups/` in your data folder and keeps the last five. Settings › **Data health** lists them, has **Back up now** for a copy on the spot, and lets an admin download or delete any backup.

### ⚙️ Settings
- **About** is new: the version you run, the licence, every connection Arca can make with its state right now (bank connection, AI, receipt scanning, map and merchant lookup), a link to the backups, and the release notes of every version, read from inside the image. Opening it makes no request anywhere.
- **Import** lives in Settings now, as two tabs: **CSV file** (the upload with Map columns, your saved profiles and recent imports) and **Bank connection** (your banks and a new **Sync log**). The Import item in the sidebar and every Import button open it; the old address still works.

### 🏠 Home
- After an update, Home shows an "Arca x.y.z is in" card once, pointing at Settings › About.

### 📖 Guide
- New pages for About and for backups; the Import and bank connection pages follow the new layout. Bug reports and feature requests on GitHub now use forms.

### 🐳 Installing and updating
Image: `damianeickhoff/arca:latest` (also `1.6.1`) on Docker Hub, mirrored to `ghcr.io/damianeickhoff/arca`. On Unraid, **Check for updates** in the Docker tab. The image is rebuilt from scratch and a fraction of its old size; updates after this one pull far less. No new tables or columns in this release. `latest` now follows the version tag only.

As always: Arca backs the database up before the first start on a new version.

## 1.6.0 — 2026-10-22
Net worth on Home, and free software under the AGPL

Arca 1.6.0 puts your net worth on Home and makes Arca free software under the AGPL.

### 🏠 Home
- A **Net worth** card takes the place of the Budget card: what you own minus what you owe today, how much it moved since the budget month started, a bar of own against owe, the last six months as a line, and the **Accounts**, **Savings goals** and **Debts** sums behind the number, each opening its own page. It uses the same figures as Insights › Net worth.
- The Budget card is gone: **Safe to spend** already shows the budget, spent, reserved and pace. Tap the budget figure on the black card to open the Budget page.
- Money flow is one column narrower to make room. Two tips point out the new card and the moved link; the Home guide page follows.

### 📄 Licence
- Arca is now licensed under the **GNU Affero General Public License v3.0**. You may run it, study it, change it and share it. Running it at home carries no obligation; whoever distributes a changed version, or runs one as a service for others, must share their changes under the same licence.

### 📖 Guide
- The roadmap's **Just shipped** block is current again, and the recurring detection tile left the board now that it has shipped.

### 🐳 Installing and updating
Image: `damianeickhoff/arca:latest` (also `1.6.0`) on Docker Hub, mirrored to `ghcr.io/damianeickhoff/arca`. On Unraid, **Check for updates** in the Docker tab. No new tables or columns in this release.

As always: **back up `/data` before updating.**

## 1.5.1 — 2026-10-22
CSV files with an account summary on top

Arca 1.5.1 fixes importing CSV files from banks that put a few lines about the account above the column names.

### 📥 CSV import
- Some banks (DKB, for example) start their export with lines like "Girokonto", "Zeitraum:" and "Kontostand vom …" before the real column names. Those files could not be mapped: Arca always took the first line as the header. Arca now finds the row with the column names by itself and skips everything above it. (#23)
- **Map columns** has a new **Column names are in** picker, for when the guess is wrong. It shows each row's contents and how many lines above it are skipped.
- A saved import profile is now recognised even when the summary lines change with every export (a new date range or balance).

Thanks to @moarsmokes for reporting this.

## 1.5.0 — 2026-10-21
Smarter recurring bills, new Plan and Insights, invites

Arca 1.5.0 redesigns the planning and insights screens, finds your regular bills by their rhythm instead of their name, and closes the sign-up page.

### 🔁 Smarter recurring detection
- Bills are found by **rhythm**: the same counterparty, once per period, at a steady interval (weekly, four-weekly, monthly, quarterly, yearly) and a steady amount. Grocery trips and Tikkies no longer turn into "bills".
- Arca **suggests** instead of deciding: Upcoming and Settings › Recurring show "found regular payments" with Accept, Edit or Not a bill. Only well-known subscriptions are accepted on their own, and those go in the change log so you can undo them.
- Quarterly and yearly bills appear in the month they are due. "No fixed date" rows are gone.
- On the first start after updating, the earlier auto-detected items are re-tested once; the ones that look like ordinary spending are listed for you to keep or remove. Nothing is deleted silently.
- Detection runs after each import and bank sync; Settings › Data health has "Look for regular payments" for a full pass.

### 🧾 Plan › Budget and Upcoming
- **Budget bills card**: overdue first, then coming up, then everything paid folded into one row. Per bill either an "auto" chip (Arca ticks it off), a black **Paid** button, or **Paid?** for a bill Arca cannot recognise, with "Teach Arca the pattern". A small Needs a category card sits under it.
- **Upcoming** opens with what still has to leave the account before payday, a running balance through the month with its lowest point, one bills list grouped Overdue / This week / Later this month with income on its day, payment-plan parts ("part 8 of 10"), **Skip this month** for savings transfers, a compact month grid, and a preview of next month.
- "Overdue" now means the due date has passed; a bill due today is just due.

### 💳 Plan › Debts
- A full-width **What if I pay extra** simulator with a three-way order: **Quickest win first**, **Highest interest first** or **Spread over all debts**. Whatever a debt cannot absorb in a month flows to the next debt in that same month.
- **Where the extra goes**: a plan table per debt (minimum, extra now, what you pay, until when, and what rolls on next).
- **This month's payments** per debt, **Log a payment** for an extra or lump sum, interest still to come in the summary, and a payoff timeline with every debt as its own area and a Balance · Interest paid switch.

### 📊 Insights
- **Overview**: a black "so far this month" card with the running total against last month, a **This month against last** chart with the budget line, Where it went as a block map, Top merchants with the by-account split, Week by week and Calendar side by side.
- **Trends**: key figures over finished months, one spending chart with group chips, **Biggest movers**, a category table that scrolls inside its card, and a 3 · 6 · 12 months · Custom control.
- **Net worth**: today's figure with the change over the range, assets above and debts below the line, every account with a sparkline, **What changed this month**, and **Update balances** for values you keep by hand (they now keep a history).

### ✨ Activity and the guide
- **Select mode** instead of checkboxes: tap Select, hold a row, or Shift-click. The bulk bar gains Merchant and Select all.
- The guide at https://damianeickhoff.github.io/Arca/ has a wider reading column and a four-column **Roadmap**.

### 🔒 Security and data
- **Sign-up is closed** after the first user. Admins create single-use invite links in Settings › Users (seven days). `ALLOW_OPEN_SIGNUP=true` reopens it if you ever lock yourself out.
- **Receipt photos** now live in `/data` with everything else and survive updates; existing ones are moved on first start.
- The settings API no longer returns secrets, transaction updates accept only known fields, and merchant statistics require a sign-in.

### 🐳 Installing and updating
Image: `damianeickhoff/arca:latest` (also `1.5.0`) on Docker Hub, mirrored to `ghcr.io/damianeickhoff/arca`. On Unraid, **Check for updates** in the Docker tab. New tables (recurring suggestions, bill skips, debt payments, manual balance history) are created automatically on start.

As always: **back up `/data` before updating.**

## 1.4.0 — 2026-10-19
Bank connection and the Arca guide

Arca 1.4.0 connects to your bank. Transactions now arrive on their own, every day, without a CSV in between. It also comes with the first version of the Arca guide.

### 🏦 Bank connection
- **Connect your bank** through Enable Banking and Arca pulls your transactions daily. Supported: ING, ABN AMRO, Rabobank, ASN, RegioBank, SNS, Triodos and Van Lanschot. For your own accounts the Enable Banking account is free.
- **Import starts with your bank.** The Import page (the sidebar item is now "Import") opens with the Bank connection card; the CSV import sits under it for banks that are not covered yet. The sidebar shows when the last sync ran, and warns in orange when a consent has run out so you can reconnect in one tap.
- **Link accounts the way you want.** Each bank account goes to an existing Arca account, a new one, or is skipped. Reconnecting keeps your links and sync history.
- **No duplicates.** Rows you already imported from a CSV are recognised and skipped; transfers between your own accounts are detected for bank rows too.
- Sync runs once a day by itself. Sync now and Sync all are in Settings › Import, and an external scheduler can trigger it with `BANK_SYNC_TOKEN` if you prefer.
- Set-up walkthrough: [Bank connection](https://damianeickhoff.github.io/Arca/transactions/bank-connection/) in the guide.

### 📖 The Arca guide
- Documentation for everything in the app, in plain language, at **https://damianeickhoff.github.io/Arca/**: installing, importing, planning, insights, settings, an FAQ and the roadmap.
- Settings › Help now opens the guide and the place to report a problem or idea.

### ✨ New
- **Add anything from anywhere.** A round black "+" beside the search field (desktop) and the orange button on the phone tab bar open one menu: Transaction, Recurring bill, Debt, Goal or Category. Ctrl/Cmd+N opens it too.
- **Recent changes with undo** in Settings › Data health: every import, rule pass, bulk move, deleted rule, merchant or category, and auto-detected recurring item is listed, and most can be undone with one tap as long as nothing touched the same rows since.
- **Rules where you need them.** The Automations panel is gone. Needs a category shows a "Worth teaching" strip for merchants that keep coming back; the category editor shows how many transactions each rule files and warns when another rule fires first; the rule dialog can test a rule on the last 90 days before you save it.
- **Teach moment.** After you pick a category in Needs a category or the Activity detail panel, Arca asks "Always file {merchant} as {category}?" and shows exactly what would move.
- **Merchants with their own category and patterns.** A merchant card now lists the patterns it is recognised by and the category it files to. Brand icon rules merged into merchants.
- **One icon picker** for categories, merchants, goals, debts and accounts: search across icons, brands and your own uploads, a live preview on a real transaction, colours and a size stepper for logos.
- **Debts show when they are paid off.** Each debt card says "Free in Mar 2028", updates live as you move the extra-payment slider and tells you how many months sooner that is.
- **Insights overview rebuilt.** A structured summary (headline, three facts and a tip) with or without AI, spending by group as bars instead of the donut, week-by-week with bills still due hatched on top, and a nudge when "Other" grows past 30%.

### 🛠 Fixes and polish
- Rules: saving a rule that already files under another category asks first; deleting a rule lets you keep its transactions or send them back to Needs a category.
- Categories: a name that already exists is flagged while you type instead of a generic save error.
- Default categories are seeded on the first run only (and on reset), not on every start.
- A brand-new installation now gets its category groups (Housing, Transport, …) from the start. Before, a first run without a prepared database ended up with every default category flat under "Other categories".
- Dialogs: a calm fade-and-settle on desktop instead of the slide from the bottom, sticky header and footer with a hairline, and headers that stay put when a dialog opens from a scrolled page.
- Settings sub-panels crossfade on desktop.

### 🐳 Installing and updating
Image: `damianeickhoff/arca:latest` (also `1.4.0`) on Docker Hub, mirrored to `ghcr.io/damianeickhoff/arca`. On Unraid, **Check for updates** in the Docker tab. New database tables for the bank connection and the change log are created automatically on start.

As always: **back up `/data` before updating.**

## 1.3.2 — 2026-10-19
Releases on Docker Hub

Same app as [1.3.1](https://github.com/damianeickhoff/Arca/releases/tag/v1.3.1), now published to Docker Hub automatically.

### 🐳 Releases
- Every release is built by GitHub Actions and pushed to Docker Hub as `damianeickhoff/arca:latest` and `damianeickhoff/arca:<version>` (this one: `1.3.2`), and mirrored to `ghcr.io/damianeickhoff/arca`.
- On Unraid nothing changes: Docker tab → **Check for updates** → apply.

### 📄 README
- The logo shows again, with screenshots of Home, Activity, Plan, Insights, Forecast and the phone in light and dark.

As always: **back up `/data` before updating.**

## 1.3.1 — 2026-10-16
Smoother onboarding

A small follow-up to [1.3.0](https://github.com/damianeickhoff/Arca/releases/tag/v1.3.0).

### ✨ Onboarding
- The step buttons stay in view in a strip under the card, instead of covering the last field on small screens.
- The final check now grows into the finish animation.
- The welcome screen shows what's ready: transactions sorted, your needs / wants / savings plan, and the bills on Upcoming.

### 🛠 Housekeeping
- The README no longer shows broken screenshot images; the shots to add are listed in `docs/screenshots`.
- Uploaded profile photos are kept out of the repository.

### 🐳 Updating
`damianeickhoff/arca:latest` on Docker Hub. On Unraid, **Check for updates** in the Docker tab, then apply. Back up `/data` first.

## 1.3.0 — 2026-10-16
A new design, payment plans, overdraft limits and AI

Arca 1.3.0 is the biggest update so far: a completely new look, and new ways to plan ahead.

### ✨ A new design
- Every screen is redesigned: a calm light-grey layout with clear cards, one black "answer" card per page, and a full dark mode.
- New logo, a full-height sidebar on desktop and a floating tab bar on phones.
- Home shows what's safe to spend, what's coming up and your accounts at a glance.
- Activity opens every transaction in a new detail panel, with search, filters and bulk edits.
- Plan brings Budget, Debts and Goals together; Insights has Overview, Trends, Net worth, Forecast and Health.
- Settings is one page, with editors as dialogs and category groups (Housing, Transport, …) that add up their categories.

### 🆕 New features
- **Payment plans**: pay one cost in parts, like the dentist in three instalments. Each part shows up in the month it's due, with progress ("2 of 3 paid, €150 left"). Add one from the recurring editor or with "Add payment plan" on Debts.
- **Overdraft limits**: give a bank account the limit your bank allows. The forecast only calls it a shortfall past that limit, draws the limit on the chart, and you choose whether the overdraft counts as money you can spend.
- **AI with Gemini (optional)**: add a free Gemini API key in Settings › AI for category suggestions in Needs a category and a written summary on Insights. Off until you switch it on; only merchant names, amounts, dates and category names are sent, never account numbers.
- Needs a category: sort transactions one at a time, and its progress now counts up as you go.

### 🛠 Fixes
- Recurring items with a future start date now appear in the forecast and in later months of Upcoming.
- The forecast's monthly plan no longer counts a recurrence outside its start and end dates.
- Bank CSV parsing (Rabobank, amounts, empty last columns), amount matching and 31st-day debt end dates.
- A new installation creates its database on first start.

### 🐳 Installing and updating
The image stays on Docker Hub: `damianeickhoff/arca:latest`. On Unraid, **Check for updates** in the Docker tab picks it up; nothing to change. New database columns are added automatically on start.

As always: **back up `/data` before updating.**

## 1.2.2 — 2026-08-01
Two fixes in the transaction editor

### 🐛 Bug fixes

- Fixed the auto-create recurring bill from transaction detail dialog to show the old dialog.
- Fixed the account balance in the editor to show a lot of decimals behind the comma.

## 1.2.1 — 2026-07-30
Financial health, onboarding tips and a desktop view

### ✨ New features

- **Financial Health**
  - Get insights into your financial situation based on transactions, debts, savings, and spending patterns.
  - Receive suggestions on how you can improve your financial health.

- **Onboarding Tips**
  - New users are now welcomed with helpful tips explaining where to find important features.
  - Many pages now include contextual tips to help you discover functionality.
  - New features will include tips to make them easier to discover.

- **Improved Balance Tracking**
  - If your bank import contains a balance column after each transaction, Arca will use this data for more accurate reports and calculations.
  - If no balance information is available, Arca will continue using other available data sources.

- **Data Health & Mapping Overview**
  - Review imported data issues directly from the Data Health section.
  - Check your column mappings to identify incorrect or unexpected imports.

- **WIP: Multi-Transaction Selection**
  - Select multiple transactions at once to edit or delete them in bulk.
  - Currently available on desktop only.

- **Desktop View**
  - Arca now includes a dedicated desktop experience.
  - The interface uses the same familiar layout as mobile, optimized for larger screens.

### 💫 Improvements

- **WIP: Dutch Language Support**
  - More parts of Arca are now available in Dutch.
  - New features will include translations from release.
  - Existing components will continue to be translated in upcoming updates.
  - See #12 for progress.

### 🐛 Bug Fixes

- Fixed the mapping import dropdown.
- Improved automatic column mapping for bank imports (for example ING exports).
- Fixed various styling issues and smaller bugs.

## 1.1.0 — 2026-07-29
Merchants, recurrence cards and a cash-flow forecast

### 🎉 What's new

- Replaced the Brand Icons with Merchants and added Merchant profiles to track the transactions per merchant
- Added a recurrence card on the bottom of each transaction that is linked to a recurrence
- You can now auto create a recurrence from within a transaction, button is gone when there is already a linked recurrence
- Added a cash flow forecast card that predicts how you're cashflow will go this period and gives warnings when you're reaching a negative so you can take action beforehand. Also added some useful graphs to the forecast analytics page.

### ✅ Improvements
- Fixed a wrong button color after a csv import
- Changed the gradient from 50% to 100% height on the onboarding page so text is better readable.
- Replaced the 'swipe to commit' to 'press and commit' to match the desktop view better
