// Se importa primero en cada prueba: lib/jwt lee JWT_SECRET al cargarse.
process.env.JWT_SECRET = 'secreto-solo-para-pruebas-0123456789abcdef';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/pruebas';
export {};
