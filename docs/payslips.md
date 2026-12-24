# Nómina (payslips): qué guarda y qué crea

"Mi nómina" (`/payslips`) es el libro de los desprendibles de nómina de la pareja. Regla
de siempre: las cifras de presupuestos e informes salen de los movimientos, nunca de los
desprendibles; el desprendible es el registro de lo que el impreso dice.

## Qué guarda cada desprendible

- Empleador, periodo impreso (`period_from` / `period_to`) y las líneas de conceptos tal
  como vienen (devengado y deducido, cantidad y valor unitario).
- Totales impresos (devengado, deducido, neto) y las deducciones rastreadas (pensión,
  salud, retención en la fuente), que es lo que pregunta la declaración.
- **Tipo de documento** (`document_type`, 1.22.0): nómina mensual (`salary`), prima,
  cesantías, intereses de cesantías u otro pago. El índice único es
  `(user_id, period_from, period_to, document_type)`: dos tipos del mismo periodo
  conviven (la prima junto al salario) y el mismo tipo dos veces se reemplaza solo con
  confirmación. El tipo lo sugiere el texto del PDF (`detectPayslipDocumentType`) y el
  usuario lo puede cambiar en la revisión.
- **Fecha de pago** (`pay_date`, 1.22.0): el día en que se registró (o se vinculó) el
  ingreso; el formulario la sugiere como el último día hábil del periodo.
- **Figuras de beneficios** (cesantías, intereses, prima, vacaciones) leídas de los
  conceptos, para la tarjeta del desprendible que las trae.

## El ingreso (1.22.0)

Guardar un desprendible de **nómina mensual** puede registrar el ingreso (interruptor
"Registrar el ingreso", activo por defecto cuando hay fecha de pago):

- Crea un movimiento de ingreso por el **neto**, con la categoría Salario, el ingreso
  recurrente del salario y la cuenta del salario (la del último depósito de salario que
  la app conoce; se puede cambiar en la revisión). `source = "payslip"`.
- O **vincula** el movimiento si ya existe: mismo monto neto dentro de los 7 días
  posteriores al fin del periodo (alerta del banco, extracto, o entrada a mano). Nunca
  se duplica el mismo dinero. `findExistingIncomeForPayslip` excluye los movimientos
  que ya son de otro desprendible.
- El **mes disponible** sale de la regla de siempre (`lib/funding-month.ts`): el salario
  cobrado a fin de mes paga el mes siguiente. Un periodo anterior a
  `income_funding_since` no crea movimiento por defecto (la revisión muestra la casilla
  apagada con la nota); si el usuario la marca, el movimiento se crea sin mes
  automático — el historial nunca se mueve.
- Los otros tipos (prima, cesantías) son solo registro: no crean ingreso.
- Editar un desprendible que **creó** su movimiento mueve el monto y la fecha del
  movimiento con él (`syncPayslipCreatedIncome`). Un desprendible que solo lo **vinculó**
  nunca lo toca.
- Borrar un desprendible pregunta si se quita el movimiento que **creó**; uno vinculado
  no se borra nunca. Borrar el desprendible borra sus archivos.

## Los archivos (1.22.0)

El PDF original vive en `<data dir>/payslip-documents/` con nombre generado (igual que
los documentos de las deudas; solo metadatos en `payslip_files`). Se sirve por
`GET /api/payslips/files/[id]` solo con sesión, al dueño del desprendible o al hogar si
lo comparte; `?download=1` lo descarga. Se puede adjuntar después desde la fila (o en
lote con "Adjuntar originales", que empareja por periodo). La pantalla avisa que el
archivo lleva el número de la cédula; la app nunca lo lee. Borrar el desprendible borra
sus archivos; el respaldo de `/data` los incluye.

## Vistas

- **`/payslips`** muestra solo el año en curso. Enlaza al historial cuando hay años
  anteriores.
- **`/payslips/historia`** es el historial: se elige el año, se ven sus totales y sus
  meses, y se comparan los años (neto, devengado, deducido, pensión, salud, retención)
  con los totales por tipo de documento.

## Pruebas

- `tests/lib/payslip-dates.test.ts`: fecha de pago sugerida, ventana de coincidencia y
  tipos de documento (valores calculados a mano).
- `tests/lib/payslip-store.test.ts`: convivencia de tipos por periodo, totales por tipo.
- `tests/lib/payslip-income.test.ts`: vinculación sin duplicado, creación con contexto
  del salario y mes disponible, edición y borrado (creado sí, vinculado nunca).
