# Nómina (payslips): qué guarda y qué crea

"Mi nómina" (`/payslips`) es el libro de los desprendibles de nómina de la pareja. Regla
de siempre: las cifras de presupuestos e informes salen de los movimientos, nunca de los
desprendibles; el desprendible es el registro de lo que el impreso dice.

Todos los miembros del hogar ven todos los desprendibles y sus archivos originales, sin
interruptor de compartir por desprendible (la columna `shared` se conserva por
compatibilidad). Cada desprendible conserva su dueño: solo el dueño puede editarlo,
borrarlo o adjuntar archivos. Las cifras de las vistas (totales del año, evolución,
totales por tipo, comparación de años y tarjetas de cesantías/prima) son por persona,
con quien inició sesión como opción por defecto y una opción «Hogar» explícitamente
etiquetada como la suma de todos; sin selector cuando solo hay un miembro o solo una
persona tiene desprendibles.

## Qué guarda cada desprendible

- Empleador, periodo impreso (`period_from` / `period_to`) y las líneas de conceptos tal
  como vienen (devengado y deducido, cantidad y valor unitario).
- Totales impresos (devengado, deducido, neto) y las deducciones rastreadas (pensión,
  salud, retención en la fuente), que es lo que pregunta la declaración.
- **Tipo de documento** (`document_type`, 1.22.0): nómina mensual (`salary`), prima,
  cesantías, intereses de cesantías u otro pago. El índice único es
  `(user_id, period_from, period_to, document_type)`: dos tipos del mismo periodo
  conviven (la prima junto al salario) y el mismo tipo dos veces se reemplaza solo con
  confirmación. El tipo lo sugiere el título o encabezado del PDF
  (`detectPayslipDocumentType`): menciones de prima, cesantías o intereses en las líneas
  de conceptos no reclasifican una nómina mensual, y un documento sin título reconocible
  queda como `other`. El usuario lo puede cambiar en la revisión.
- **Fecha de pago** (`pay_date`, 1.22.0): el día en que se registró (o se vinculó) el
  ingreso; el formulario la sugiere como el último día hábil del periodo.
- **Figuras de beneficios** (cesantías, intereses, prima, vacaciones) leídas de los
  conceptos, para la tarjeta del desprendible que las trae.

## El ingreso (1.22.0)

Guardar un desprendible de **nómina mensual** puede registrar el ingreso (interruptor
"Registrar el ingreso", solo con neto positivo y fecha de pago; un neto nulo o menor o
igual a cero nunca crea ingreso ni en el cliente ni en el servidor):

- Crea un movimiento de ingreso por el **neto**, con la categoría Salario, el ingreso
  recurrente del salario y la cuenta del salario (la del último depósito de salario que
  la app conoce; se puede cambiar en la revisión, y "Sin cuenta" se respeta como nula en
  vez de volver a la cuenta por defecto). `source = "payslip"`.
- O **vincula** el movimiento si ya existe: misma cuenta de salario elegida, evidencia de
  salario (categoría Salario, ítem recurrente del salario o descripción de nómina/sueldo)
  y monto dentro de la ventana del periodo, desde 10 días antes de `period_end` hasta 7
  días después, con tolerancia de 1 unidad monetaria. Excluye reembolsos, transferencias
  y movimientos que ya pertenecen a otro desprendible. Si hay dos candidatos exactos o
  una coincidencia cercana (dentro del 1 %), no elige: pide confirmación con
  `{ error: "ambiguous", candidates }`. El **preview** de la subida
  (`/api/payslips/preview`) devuelve las mismas coincidencias (`incomeMatches`) para
  confirmarlas en la revisión.
- El **mes disponible** sale de la regla de siempre (`lib/funding-month.ts`): el salario
  cobrado a fin de mes paga el mes siguiente. Un periodo anterior a
  `income_funding_since` no crea movimiento por defecto (la revisión muestra la casilla
  apagada con la nota); si el usuario la marca, el movimiento se crea sin mes
  automático: el historial nunca se mueve.
- Los otros tipos (prima, cesantías) son solo registro: no crean ingreso. Cambiar un
  desprendible de salario a prima, cesantías u otro pago limpia su vínculo y borra solo
  el movimiento que había creado; uno que solo estaba vinculado se queda.
- Editar un desprendible que **creó** su movimiento mueve el monto y la fecha del
  movimiento con él (`syncPayslipCreatedIncome`), también al reemplazarlo por subida con
  `replace: true` sin `id`. Un desprendible que solo lo **vinculó** nunca lo toca.
- Una alerta del banco o un extracto que llegan después reconocen el movimiento creado
  por el desprendible (aunque no tenga cuenta) y no registran un segundo salario.
- El registro es atómico: dos envíos simultáneos crean un solo movimiento, y un choque
  del índice único al guardar responde un conflicto controlado.
- Borrar un desprendible pregunta si se quita el movimiento que **creó**; uno vinculado
  no se borra nunca. Borrar el desprendible borra sus archivos.

## Los archivos (1.22.0)

El PDF original vive en `<data dir>/payslip-documents/` con nombre generado (igual que
los documentos de las deudas; solo metadatos en `payslip_files`). Se sirve por
`GET /api/payslips/files/[id]` solo con sesión, a cualquier miembro del hogar;
`?download=1` lo descarga. Solo el dueño puede adjuntar o borrar archivos.

- La subida normal y la subida en lote guardan el archivo original después de guardar el
  desprendible (el `File` elegido se conserva hasta entonces); si falla se reintenta una
  vez y la pantalla avisa con opción de reintentar. El límite es de 10 MB tanto en el
  preview como al guardar, y se comprueban los bytes mágicos del PDF o de la imagen.
- Se puede adjuntar después desde la fila (o en lote con "Adjuntar originales", que
  empareja por periodo **y** tipo de documento y alcanza años anteriores). El historial
  también muestra los archivos de cada año para verlos, descargarlos y adjuntarlos.
- La pantalla avisa que el archivo lleva el número de la cédula; la app nunca lo lee.
  Borrar el desprendible borra sus archivos, y si falla el borrado del archivo en disco
  no se elimina la fila; el respaldo de `/data` los incluye.

## Vistas

- **`/payslips`** muestra solo el año en curso. Enlaza al historial cuando hay años
  anteriores.
- **`/payslips/historia`** es el historial: se elige el año, se ven sus totales, sus
  meses y sus desprendibles con sus archivos (ver, descargar, adjuntar), y se comparan
  los años (neto, devengado, deducido, pensión, salud, retención) con los totales por
  tipo de documento.

## Pruebas

- `tests/lib/payslip-dates.test.ts`: fecha de pago sugerida, ventana de coincidencia
  (10 días antes y 7 después), tolerancia, coincidencias cercanas y tipos de documento.
- `tests/lib/payslip-store.test.ts`: convivencia de tipos por periodo, totales por tipo,
  neto cero y emparejamiento de originales por periodo y tipo.
- `tests/lib/payslip-income.test.ts` y `tests/lib/payslip-income-matching.test.ts`:
  vinculación sin duplicado por cuenta y evidencia de salario, exclusión de reembolsos y
  transferencias, ambigüedad, neto inválido, atomicidad y edición/borrado.
- `tests/lib/payslip-income-alerts.test.ts`: alerta y extracto posteriores al salario
  creado por el desprendible.
- `tests/lib/payslip-save-route.test.ts`, `tests/lib/payslip-files-api.test.ts` y
  `tests/lib/upgrade-from-1-21.test.ts`: rutas de guardado, archivos, preview y
  migración desde la base desplegada.
