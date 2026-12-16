# Remote Seed via Postman (HTTP)

> **Nota sobre seeding local vs. remoto:** Para entornos locales o Docker podés poblar datos demo directamente por CLI con `npm run seed:demo` (que crea usuarios `@vitalis.example` con contraseña `DemoPass123!`). Usá esta colección de Postman para poblar instancias **remotas/AWS** estrictamente por HTTP (`@vitalis.com` / `@email.com` con `Password123!`, personalizable mediante variables del Environment).

Permite ejecutar desde **Postman** un seed idempotente contra el backend desplegado en AWS (o en local) usando únicamente los endpoints REST de la API.

## Archivos

- `postman/Clinica_Vitalis_AWS_Seed.postman_collection.json`: Colección importable con dos requests:
  - **`Seed AWS Database (Idempotent)`**: verifica `/health` y ejecuta el seed completo e idempotente.
  - **`Admin Login (Get Token)`**: inicia sesión como admin (`POST /api/v1/auth/login`) usando `{{adminEmail}}` y `{{adminPassword}}` y guarda `{{adminToken}}` para pruebas manuales posteriores.
- `postman/Clinica_Vitalis_AWS_Seed.postman_environment.json`: Environment plantilla (`Clínica Vitalis - AWS Seed (Template)`) con los datos demo precargados y `baseUrl`, `adminEmail` y `adminPassword` vacíos para completar localmente en Postman.
- `postman/seed-script.js`: Script Post-response (Tests) standalone (idéntico al embebido en `Seed AWS Database (Idempotent)`).

## Prerrequisito en el Servidor / AWS (Administrador)

La API pública **no expone ningún endpoint para registrar administradores** (`POST /api/v1/auth/register` siempre crea pacientes y `POST /api/v1/practitioners` siempre crea médicos).

- El usuario `admin` debe existir previamente en MongoDB, provisionado desde el servidor con `npm run seed:admin` (usando `INITIAL_ADMIN_EMAIL` e `INITIAL_ADMIN_PASSWORD` configurados en el `.env` privado del backend).
- Por seguridad, `adminEmail` y `adminPassword` vienen **vacíos** en `Clinica_Vitalis_AWS_Seed.postman_environment.json` y tampoco están hardcodeados en el script; debés cargarlos localmente en Postman antes de ejecutar el seed.

## Cómo usarlo

1. Importa en Postman:
   - `postman/Clinica_Vitalis_AWS_Seed.postman_collection.json`
   - `postman/Clinica_Vitalis_AWS_Seed.postman_environment.json`
2. Selecciona el Environment **`Clínica Vitalis - AWS Seed (Template)`** y completa en la columna **Current value**:
   - `baseUrl` (ej. `https://api.tudominio.com` o `http://localhost:3000`)
   - `adminEmail` y `adminPassword` (opcionalmente podés guardar estos dos en **Postman Vault** en lugar del Environment).
3. Abre el request **`Seed AWS Database (Idempotent)`** y haz clic en **Send**.
4. Verifica los resultados:
   - Pestaña **Test Results**: los **8 checks** deben quedar en verde.
   - Pestaña **Visualize**: muestra la respuesta de `/health` junto con `data.token` (`adminToken`).
   - **Postman Console** (`View > Show Postman Console`): imprime `Admin accessToken` y el resumen completo (`summary`). Además guarda `adminToken` automáticamente en el Environment y en la Colección.

## Credenciales demo actuales (Pacientes y Médicos)

> Contraseña compartida por todos los pacientes y médicos demo (variable `demoPassword` del Environment; el backend exige mínimo 8 caracteres): **`Password123!`**

### Pacientes (5)

| Nombre | Email | Contraseña | DNI | Variable de override |
| :--- | :--- | :--- | :--- | :--- |
| María González | `maria.gonzalez@email.com` | `Password123!` | `34567890` | `seedPatientEmail` / `seedPatientDni` |
| Juan Pérez | `juan.perez@email.com` | `Password123!` | `36123456` | — |
| Lucía Ramírez | `lucia.ramirez@email.com` | `Password123!` | `48945120` | — |
| Mateo Silva | `mateo.silva@email.com` | `Password123!` | `46789012` | — |
| Sofía Morales | `sofia.morales@email.com` | `Password123!` | `29456781` | — |

### Médicos (3)

| Nombre | Especialidad | Email | Contraseña | Matrícula | Consultorio | Variable de override |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Dr. Roberto Gómez | Cardiología | `roberto.gomez@vitalis.com` | `Password123!` | `MP-11421` | `Consultorio 201` | `seedCardioEmail` / `seedCardioLicense` |
| Dra. Laura Fernández | Pediatría | `laura.fernandez@vitalis.com` | `Password123!` | `MP-11875` | `Consultorio 202` | `seedPedia1Email` / `seedPedia1License` |
| Dr. Martín Herrera | Pediatría | `martin.herrera@vitalis.com` | `Password123!` | `MP-11930` | `Consultorio 203` | `seedPedia2Email` / `seedPedia2License` |

## Qué crea / verifica el seed (idempotente)

1. `GET /health` — Verifica que el backend responde `200 OK`.
2. `POST /api/v1/auth/login` — Autentica al administrador configurado en `adminEmail` / `adminPassword`, guarda `adminToken` en Environment y Colección, y lo expone en consola y en **Visualize**.
3. `POST /api/v1/auth/register` — Crea o reutiliza los **5 pacientes** detallados arriba.
4. `POST /api/v1/practitioners` + login — Crea o reutiliza los **3 médicos** detallados arriba y obtiene sus JWTs.
5. `POST /api/v1/practitioners/:id/availability` — **33 bloques horarios semanales** (11 por médico, lunes a sábado).
6. `POST /api/v1/appointments` + `POST /api/v1/encounters` + `/vitals` + `/soap` — **6 turnos pasados** en estado `attended` con consulta clínica, signos vitales y nota SOAP completa repartidos entre los 5 pacientes y los 3 médicos.
7. `POST /api/v1/appointments` (+ `PATCH /cancel`) — **7 turnos futuros** en estado `booked` y **2 turnos** en estado `cancelled`.
8. `POST /api/v1/patients/:id/medical-problems` — **12 problemas médicos** (`chronic`, `acute`, `history`) distribuidos entre los 5 pacientes.
