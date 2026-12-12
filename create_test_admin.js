import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
dotenv.config();

const MONGO_URI = process.env.MONGODB_ATLAS_URI || process.env.MONGODB_URI;
const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD;

if (!MONGO_URI || !ADMIN_PASSWORD) {
    console.error('MONGODB_ATLAS_URI (or MONGODB_URI) and ADMIN_INITIAL_PASSWORD are required in environment variables.');
    process.exit(1);
}

async function run() {
    try {
        await mongoose.connect(MONGO_URI);
        const hashedPassword = await bcrypt.hash(ADMIN_PASSWORD, 10);
        const result = await mongoose.connection.db.collection('users').updateOne(
            { email: 'test_admin@example.com' },
            {
                $set: {
                    name: 'Test Admin',
                    password: hashedPassword,
                    role: 'admin',
                    isVendor: false,
                    isVerified: true,
                    updatedAt: new Date()
                },
                $setOnInsert: { createdAt: new Date() }
            },
            { upsert: true }
        );
        console.log('Admin user created/updated:', result);
        process.exit(0);
    } catch (err) {
        console.error(err);
        process.exit(1);
    }
}
run();
