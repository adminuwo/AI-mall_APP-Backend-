import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
dotenv.config();

const MONGO_URI = process.env.MONGODB_ATLAS_URI || process.env.MONGODB_URI;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@uwo24.com';
const ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD;

if (!MONGO_URI || !ADMIN_PASSWORD) {
    console.error('Missing MONGODB_ATLAS_URI (or MONGODB_URI) or ADMIN_INITIAL_PASSWORD in environment variables.');
    process.exit(1);
}

async function createAdmin() {
    try {
        console.log('Connecting to MongoDB...');
        await mongoose.connect(MONGO_URI);
        console.log('Connected.');

        const email = ADMIN_EMAIL;
        const hashedPassword = await bcrypt.hash(ADMIN_PASSWORD, 10);

        const result = await mongoose.connection.db.collection('users').updateOne(
            { email: email },
            {
                $set: {
                    name: 'UWO Admin',
                    email: email,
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

        if (result.upsertedCount > 0) {
            console.log(`Successfully created new admin user: ${email}`);
        } else {
            console.log(`Successfully updated existing admin user: ${email}`);
        }

        console.log('Admin password updated from ADMIN_INITIAL_PASSWORD environment variable.');
        process.exit(0);
    } catch (err) {
        console.error('Error creating admin:', err);
        process.exit(1);
    }
}

createAdmin();
