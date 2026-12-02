const { MongoClient } = require('mongodb');
const { crearApp } = require('./app');

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error('Falta la variable de entorno MONGODB_URI');
  process.exit(1);
}

(async () => {
  const cliente = new MongoClient(uri);
  await cliente.connect();
  console.log('Conectado a MongoDB');

  const app = crearApp(cliente.db('bd_petcare'));
  await app.sembrar();

  const puerto = process.env.PORT || 3000;
  app.listen(puerto, '0.0.0.0', () => console.log(`PetCare API escuchando en el puerto ${puerto}`));
})().catch((e) => {
  console.error('No se pudo iniciar el servidor:', e.message);
  process.exit(1);
});
