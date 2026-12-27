import mongoose, { Schema, Document } from 'mongoose';

/**
 * Intento fallido de inicio de sesión en la pantalla «Conectar» del conector
 * de Claude. Se guarda en la base (y no en la memoria del servidor) para que
 * el límite de intentos valga en todas las instancias de Vercel. El correo se
 * guarda como HMAC, nunca en claro. Mongo borra cada registro a los 15 minutos.
 */
export interface IOAuthLoginFailure extends Document {
  keyHash: string;
  createdAt: Date;
}

const OAuthLoginFailureSchema = new Schema<IOAuthLoginFailure>({
  keyHash: { type: String, required: true, index: true },
  createdAt: { type: Date, default: Date.now, expires: 15 * 60 },
});

export default (mongoose.models
  .OAuthLoginFailure as mongoose.Model<IOAuthLoginFailure>) ||
  mongoose.model<IOAuthLoginFailure>(
    'OAuthLoginFailure',
    OAuthLoginFailureSchema,
    'oauth_login_failures'
  );
