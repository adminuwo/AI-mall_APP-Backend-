import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });

const MONGO_URI = process.env.MONGODB_ATLAS_URI || process.env.MONGODB_URI;
const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD;

async function setAdmin() {
    if (!MONGO_URI || !ADMIN_PASSWORD) {
        console.error('MONGODB_ATLAS_URI (or MONGODB_URI) and ADMIN_INITIAL_PASSWORD must be set in environment variables.');
        process.exit(1);
    }

    try {
        console.log('Connecting to MongoDB...');
        await mongoose.connect(MONGO_URI);
        console.log('Connected.');

        const email = process.env.ADMIN_EMAIL || 'admin@uwo24.com';

        console.log(`Setting credentials for: ${email}`);

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(ADMIN_PASSWORD, salt);

        const result = await mongoose.connection.db.collection('users').updateOne(
            { email: email.toLowerCase().trim() },
            {
                $set: {
                    name: 'System Admin',
                    email: email.toLowerCase().trim(),
                    password: hashedPassword,
                    role: 'admin',
                    isVerified: true,
                    isBlocked: false,
                    updatedAt: new Date()
                },
                $setOnInsert: { createdAt: new Date() }
            },
            { upsert: true }
        );

        if (result.upsertedCount > 0) {
            console.log(`✅ Successfully created new admin user: ${email}`);
        } else {
            console.log(`✅ Successfully updated existing admin user: ${email}`);
        }

        console.log('--- Verification ---');
        const user = await mongoose.connection.db.collection('users').findOne({ email: email.toLowerCase().trim() });
        console.log('User in DB:', JSON.stringify({
            email: user.email,
            role: user.role,
            isVerified: user.isVerified,
            isBlocked: user.isBlocked
        }, null, 2));

        process.exit(0);
    } catch (err) {
        console.error('❌ Error setting admin:', err);
        process.exit(1);
    }
}

setAdmin();
