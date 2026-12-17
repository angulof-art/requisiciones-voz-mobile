# Pedidos por Voz V2

## Candidata 2.0.0-rc.23

- Un toque inicia el dictado y otro lo detiene en teléfonos, tabletas y computadoras. Si el navegador lo interrumpe, el botón queda disponible para volver a intentarlo.

## Candidata 2.0.0-rc.22

- El PDF aprovecha el espacio de una página A4 para mostrar un pedido de 17 productos y seis familias. Los pedidos más largos continúan en páginas adicionales.
- El PDF consolida las líneas pendientes del mismo producto y unidad al generarse, incluso en pedidos guardados.

## Candidata 2.0.0-rc.21

- El pedido suma cantidades del mismo producto y unidad al dictar o agregar productos frecuentes. Las líneas pendientes de revisión conservan esa condición.
- PDF y Excel ordenan los productos por familia y por nombre. El PDF muestra encabezados y Excel incluye una hoja por familia.
- Si Safari interrumpe el dictado, el botón principal permite volver a intentarlo y mantiene visible la opción del teclado.

## Candidata 2.0.0-rc.20

- En iPhone y iPad, otro toque permite volver a dictar aunque Safari todavía esté cerrando la sesión anterior. Los productos ya reconocidos y el texto pendiente se conservan.
- En la app instalada, el botón vuelve a enfocar el campo aunque iOS haya ocultado el teclado sin quitar el foco.

## Candidata 2.0.0-rc.19

- En iPhone y iPad, cada intento en Safari usa una sesión de dictado nueva. La app conserva la transcripción parcial para que pueda revisarla.
- La aplicación instalada en la pantalla de inicio abre el dictado del teclado. Safari también ofrece esa opción si el micrófono de la app falla.

## Candidata 2.0.0-rc.18

- Los conflictos de sincronización muestran el estado, la revisión y los productos de la copia local y de Supabase.
- La app guarda las líneas nuevas o modificadas antes de retirar las que se quitaron del pedido.
- Si falla una distribución por correo, la app identifica los grupos confirmados y los conserva al reintentar desde la misma vista previa.
- Los borradores se pueden volver a abrir sin conexión. El tablero conserva los pedidos antiguos con fechas inválidas y los excluye del indicador de pedidos de hoy.

## Una forma mas rapida de pedir

Dicte varios productos en una sola frase o escribalos manualmente. La aplicacion
separa producto, cantidad y unidad, usa el catalogo del restaurante y deja en
revision cualquier coincidencia dudosa para evitar cambios silenciosos.

## Revision clara

Cada linea puede editarse, duplicarse, eliminarse o volver a dictarse. El pedido
no se envia con cantidades invalidas, productos incompletos o lineas pendientes de
revision.

## Flujo entre departamentos

Los pedidos incluyen origen, destino, prioridad y fecha requerida. Cocina puede
enviar a Bodega y el equipo receptor puede registrar recibido, preparando,
entrega parcial, faltante, sustitucion y entrega completa. El solicitante confirma
la recepcion y el cierre queda auditado.

## Trabajo diario

- Nuevo pedido visible y rapido.
- Historial con busqueda, filtros y duplicado.
- Favoritos separados por usuario.
- Catalogo maestro de 327 productos.
- Dashboard para responsables autorizados.
- PDF profesional, Excel de tres columnas, CSV y Compartir.

## Sin conexion

Los borradores, lineas, configuracion, favoritos y cola sobreviven al cierre del
navegador. Al recuperar Internet, los cambios pendientes se sincronizan sin crear
copias duplicadas.

## Seguridad

El acceso requiere una cuenta asignada. Organizacion, sede, departamento y rol
limitan lo que cada persona puede ver o modificar. El acceso anonimo permanece
cerrado y la aplicacion no contiene claves privadas.

## Correo

La distribucion por grupos y la vista previa estan incluidas, pero el envio queda
desactivado hasta configurar un dominio, remitente, secretos y destinatarios
autorizados. Mientras tanto, PDF, Excel y Compartir siguen disponibles.
