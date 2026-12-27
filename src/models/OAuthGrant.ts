import mongoose, { Schema, Document } from 'mongoose';

/**
 * Sesión de OAuth del conector MCP de Claude (una por cada vez que alguien
 * pulsa «Conectar»). Guarda solo el hash del token de renovación vigente, para
 * poder rotarlo, detectar su reutilización y revocar la sesión.
 */
export interface IOAuthGrant extends Document {
  familyId: string;
  userId: string;
  clientIdHash: string;
  clientName: string;
  scope: string;
  resource: string;
  codeJti: string;
  refreshHash: string;
  previousRefreshHash?: string;
  rotatedAt?: Date;
  refreshExpiresAt: Date;
  revokedAt?: Date;
  revokedReason?: string;
  lastUsedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const OAuthGrantSchema = new Schema<IOAuthGrant>(
  {
    familyId: { type: String, required: true, unique: true },
    userId: { type: String, required: true, index: true },
    clientIdHash: { type: String, required: true },
    clientName: { type: String, default: 'Claude' },
    scope: { type: String, required: true },
    resource: { type: String, required: true },
    // Un código de autorización solo puede canjearse una vez.
    codeJti: { type: String, required: true, unique: true },
    refreshHash: { type: String, required: true },
    previousRefreshHash: { type: String },
    rotatedAt: { type: Date },
    // Mongo borra la sesión sola cuando vence el token de renovación.
    refreshExpiresAt: { type: Date, required: true, expires: 0 },
    revokedAt: { type: Date },
    revokedReason: { type: String },
    lastUsedAt: { type: Date },
  },
  { timestamps: true }
);

export default (mongoose.models.OAuthGrant as mongoose.Model<IOAuthGrant>) ||
  mongoose.model<IOAuthGrant>('OAuthGrant', OAuthGrantSchema, 'oauth_grants');
