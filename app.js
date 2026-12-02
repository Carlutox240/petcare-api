const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const TIPOS = ['perro', 'gato', 'otro'];
const tipoValido = (t) => TIPOS.includes(t);
const emailValido = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

const publico = (u) => ({ id: u.id, nombre: u.nombre, correo: u.correo, rol: u.rol });
const mascotaPublica = (m) => ({
  id: m.id, usuario_id: m.usuario_id, nombre: m.nombre, tipo: m.tipo, raza: m.raza,
  edad: m.edad, notas: m.notas, foto: m.foto, duenio: m.duenio,
});

function detectarMime(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.length > 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function crearApp(db) {
  const app = express();
  app.set('trust proxy', true);
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));

  const usuarios = db.collection('usuarios');
  const mascotas = db.collection('mascotas');
  const imagenes = db.collection('imagenes_admin');
  const favoritos = db.collection('favoritos');
  const fotos = db.collection('fotos');
  const contadores = db.collection('contadores');

  const error = (res, mensaje, codigo = 400) => res.status(codigo).json({ status: 'error', message: mensaje });

  // Ids numéricos (1, 2, 3...) para que la app funcione igual que con MySQL
  const siguienteId = async (nombre) => {
    const r = await contadores.findOneAndUpdate(
      { _id: nombre }, { $inc: { valor: 1 } }, { upsert: true, returnDocument: 'after' }
    );
    return r.valor;
  };

  const ruta = (fn) => (req, res) =>
    fn(req, res).catch((e) => {
      console.error(e);
      error(res, 'Error interno del servidor', 500);
    });

  const esAdmin = async (uid) => {
    const u = await usuarios.findOne({ id: uid });
    return !!u && u.rol === 'admin';
  };

  /* ---------- Estado (sirve para "despertar" el servidor) ---------- */
  app.get('/', (req, res) => res.json({ status: 'ok', app: 'PetCare API' }));

  /* ---------- Registro y login ---------- */
  app.post('/registro.php', ruta(async (req, res) => {
    const nombre = String(req.body.nombre ?? '').trim();
    const correo = String(req.body.correo ?? '').trim().toLowerCase();
    const password = String(req.body.password ?? '');

    if (!nombre) return error(res, 'Escribe tu nombre');
    if (!emailValido(correo)) return error(res, 'El correo no tiene un formato válido');
    if (password.length < 6) return error(res, 'La contraseña debe tener mínimo 6 caracteres');
    if (await usuarios.findOne({ correo })) return error(res, 'Ese correo ya está registrado', 409);

    const usuario = {
      id: await siguienteId('usuarios'), nombre, correo,
      password: await bcrypt.hash(password, 10), rol: 'usuario', created_at: new Date(),
    };
    await usuarios.insertOne(usuario);
    res.status(201).json({ status: 'success', message: 'Usuario registrado', usuario: publico(usuario) });
  }));

  app.post('/login.php', ruta(async (req, res) => {
    const correo = String(req.body.correo ?? '').trim().toLowerCase();
    const password = String(req.body.password ?? '');
    if (!correo || !password) return error(res, 'Escribe tu correo y contraseña');

    const u = await usuarios.findOne({ correo });
    if (!u || !(await bcrypt.compare(password, u.password))) {
      return error(res, 'Correo o contraseña incorrectos', 401);
    }
    res.json({ status: 'success', message: 'Bienvenido', usuario: publico(u) });
  }));

  /* ---------- Mascotas (CRUD) ---------- */
  const validarMascota = (b) => {
    const nombre = String(b.nombre ?? '').trim();
    const tipo = b.tipo ?? 'perro';
    const edad = Number(b.edad);
    if (!nombre) return { error: 'Escribe el nombre de la mascota' };
    if (!tipoValido(tipo)) return { error: 'Tipo de mascota no válido' };
    if (b.edad === '' || b.edad === undefined || b.edad === null || !Number.isFinite(edad) || edad < 0 || edad > 40) {
      return { error: 'La edad debe ser un número entre 0 y 40' };
    }
    return {
      datos: {
        nombre, tipo, raza: String(b.raza ?? '').trim(), edad: Math.trunc(edad),
        notas: String(b.notas ?? '').trim(), foto: String(b.foto ?? '').trim(),
      },
    };
  };

  app.get('/mascotas.php', ruta(async (req, res) => {
    const filtro = req.query.usuario_id !== undefined ? { usuario_id: Number(req.query.usuario_id) } : {};
    const lista = await mascotas.find(filtro, { sort: { id: -1 } }).toArray();
    res.json(lista.map(mascotaPublica));
  }));

  app.post('/mascotas.php', ruta(async (req, res) => {
    const uid = Number(req.body.usuario_id);
    if (!uid) return error(res, 'Falta el usuario');
    const dueno = await usuarios.findOne({ id: uid });
    if (!dueno) return error(res, 'Usuario no encontrado', 404);
    const v = validarMascota(req.body);
    if (v.error) return error(res, v.error);

    const id = await siguienteId('mascotas');
    await mascotas.insertOne({ id, usuario_id: uid, ...v.datos, duenio: dueno.nombre, created_at: new Date() });
    res.status(201).json({ status: 'success', message: 'Mascota registrada', id });
  }));

  app.put('/mascotas.php', ruta(async (req, res) => {
    const id = Number(req.body.id);
    const uid = Number(req.body.usuario_id);
    if (!id || !uid) return error(res, 'Faltan datos');
    const v = validarMascota(req.body);
    if (v.error) return error(res, v.error);

    // Solo el dueño puede editar
    if (!(await mascotas.findOne({ id, usuario_id: uid }))) return error(res, 'Mascota no encontrada', 404);
    await mascotas.updateOne({ id }, { $set: v.datos });
    res.json({ status: 'success', message: 'Mascota actualizada' });
  }));

  app.delete('/mascotas.php', ruta(async (req, res) => {
    const id = Number(req.query.id);
    const uid = Number(req.query.usuario_id);
    if (!id || !uid) return error(res, 'Faltan datos');
    const r = await mascotas.deleteOne({ id, usuario_id: uid });
    if (r.deletedCount === 0) return error(res, 'Mascota no encontrada', 404);
    res.json({ status: 'success', message: 'Mascota eliminada' });
  }));

  /* ---------- Imágenes del administrador ---------- */
  const validarImagen = (b) => {
    const titulo = String(b.titulo ?? '').trim();
    const tipo = b.tipo ?? 'perro';
    const url = String(b.url ?? '').trim();
    if (!titulo) return { error: 'Escribe un título' };
    if (!tipoValido(tipo)) return { error: 'Tipo no válido' };
    if (!/^https?:\/\//i.test(url)) return { error: 'El enlace debe empezar con http:// o https://' };
    return { datos: { titulo, tipo, url } };
  };

  app.get('/imagenes.php', ruta(async (req, res) => {
    const lista = await imagenes.find({}, { sort: { id: -1 } }).toArray();
    res.json(lista.map((i) => ({ id: i.id, titulo: i.titulo, tipo: i.tipo, url: i.url })));
  }));

  app.post('/imagenes.php', ruta(async (req, res) => {
    if (!(await esAdmin(Number(req.body.usuario_id)))) return error(res, 'Solo el administrador puede hacer esto', 403);
    const v = validarImagen(req.body);
    if (v.error) return error(res, v.error);
    const id = await siguienteId('imagenes_admin');
    await imagenes.insertOne({ id, ...v.datos, created_at: new Date() });
    res.status(201).json({ status: 'success', message: 'Imagen agregada', id });
  }));

  app.put('/imagenes.php', ruta(async (req, res) => {
    if (!(await esAdmin(Number(req.body.usuario_id)))) return error(res, 'Solo el administrador puede hacer esto', 403);
    const id = Number(req.body.id);
    if (!id) return error(res, 'Falta el id');
    const v = validarImagen(req.body);
    if (v.error) return error(res, v.error);
    await imagenes.updateOne({ id }, { $set: v.datos });
    res.json({ status: 'success', message: 'Imagen actualizada' });
  }));

  app.delete('/imagenes.php', ruta(async (req, res) => {
    if (!(await esAdmin(Number(req.query.usuario_id)))) return error(res, 'Solo el administrador puede hacer esto', 403);
    const id = Number(req.query.id);
    if (!id) return error(res, 'Falta el id');
    const r = await imagenes.deleteOne({ id });
    if (r.deletedCount === 0) return error(res, 'Imagen no encontrada', 404);
    res.json({ status: 'success', message: 'Imagen eliminada' });
  }));

  /* ---------- Favoritos ---------- */
  app.get('/favoritos.php', ruta(async (req, res) => {
    const uid = Number(req.query.usuario_id);
    if (!uid) return error(res, 'Falta el usuario');
    const lista = await favoritos.find({ usuario_id: uid }, { sort: { id: -1 } }).toArray();
    res.json(lista.map((f) => ({ id: f.id, titulo: f.titulo, tipo: f.tipo, foto_url: f.foto_url })));
  }));

  // Alterna: si ya es favorito lo quita, si no lo agrega
  app.post('/favoritos.php', ruta(async (req, res) => {
    const uid = Number(req.body.usuario_id);
    const titulo = String(req.body.titulo ?? '').trim();
    const tipo = req.body.tipo ?? 'perro';
    const foto = String(req.body.foto_url ?? '').trim();
    if (!uid || !titulo || !foto) return error(res, 'Faltan datos');
    if (!tipoValido(tipo)) return error(res, 'Tipo no válido');

    const existe = await favoritos.findOne({ usuario_id: uid, foto_url: foto });
    if (existe) {
      await favoritos.deleteOne({ id: existe.id });
      return res.json({ status: 'success', favorito: false });
    }
    await favoritos.insertOne({ id: await siguienteId('favoritos'), usuario_id: uid, titulo, tipo, foto_url: foto, created_at: new Date() });
    res.status(201).json({ status: 'success', favorito: true });
  }));

  /* ---------- Fotos subidas por los usuarios ---------- */
  app.post('/subir.php', ruta(async (req, res) => {
    let b64 = String(req.body.imagen ?? '');
    if (!b64) return error(res, 'No se recibió la imagen');
    if (b64.includes(',')) b64 = b64.slice(b64.indexOf(',') + 1);

    const buf = Buffer.from(b64, 'base64');
    if (!buf.length) return error(res, 'No se recibió la imagen');
    if (buf.length > 5 * 1024 * 1024) return error(res, 'La imagen no debe pesar más de 5 MB');
    const mime = detectarMime(buf);
    if (!mime) return error(res, 'Solo se permiten imágenes JPG, PNG o WEBP');

    const id = crypto.randomBytes(8).toString('hex');
    await fotos.insertOne({ id, mime, datos: buf, created_at: new Date() });

    const base = `${req.protocol}://${req.get('host')}`;
    res.status(201).json({ status: 'success', url: `${base}/uploads/${id}` });
  }));

  app.get('/uploads/:id', ruta(async (req, res) => {
    const f = await fotos.findOne({ id: req.params.id });
    if (!f) return res.status(404).send('No encontrada');
    const datos = Buffer.isBuffer(f.datos) ? f.datos : Buffer.from(f.datos.buffer);
    res.set('Content-Type', f.mime);
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(datos);
  }));

  /* ---------- Datos iniciales: administrador e imágenes de ejemplo ---------- */
  app.sembrar = async () => {
    if (!(await usuarios.findOne({ correo: 'admin@petcare.com' }))) {
      await usuarios.insertOne({
        id: await siguienteId('usuarios'), nombre: 'Administrador', correo: 'admin@petcare.com',
        password: await bcrypt.hash('admin123', 10), rol: 'admin', created_at: new Date(),
      });
      console.log('Administrador creado: admin@petcare.com / admin123');
    }
    if ((await imagenes.countDocuments({})) === 0) {
      const ejemplo = [
        ['Cachorro feliz', 'perro', 'https://placedog.net/600/450?id=12'],
        ['Paseo en el parque', 'perro', 'https://placedog.net/600/450?id=25'],
        ['Gatito curioso', 'gato', 'https://cataas.com/cat?width=600&height=450'],
      ];
      for (const [titulo, tipo, url] of ejemplo) {
        await imagenes.insertOne({ id: await siguienteId('imagenes_admin'), titulo, tipo, url, created_at: new Date() });
      }
      console.log('Imágenes de ejemplo creadas');
    }
  };

  return app;
}

module.exports = { crearApp };
