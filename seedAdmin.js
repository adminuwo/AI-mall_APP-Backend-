import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load env variables
dotenv.config({ path: path.join(__dirname, '.env') });

const userSchema = new mongoose.Schema({
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String, required: true },
    isVerified: { type: Boolean, default: false },
    role: { type: String, default: "user" },
    isVendor: { type: Boolean, default: false }
}, { timestamps: true });

const User = mongoose.model('User', userSchema);

async function seedAdmin() {
    try {
        const uri = process.env.MONGODB_ATLAS_URI || process.env.MONGODB_URI;
        const adminPassword = process.env.ADMIN_INITIAL_PASSWORD;
        if (!uri || !adminPassword) {
            console.error('MONGODB_ATLAS_URI and ADMIN_INITIAL_PASSWORD are required in environment variables.');
            process.exit(1);
        }

        await mongoose.connect(uri);
        console.log('Connected to MongoDB');

        const adminEmail = process.env.ADMIN_EMAIL || 'admin@uwo24.com';
        const hashedPassword = await bcrypt.hash(adminPassword, 10);

        const existingUser = await User.findOne({ email: adminEmail });

        if (existingUser) {
            existingUser.password = hashedPassword;
            existingUser.role = 'admin';
            existingUser.isVerified = true;
            await existingUser.save();
            console.log(`Admin user ${adminEmail} updated successfully.`);
        } else {
            await User.create({
                name: 'System Admin',
                email: adminEmail,
                password: hashedPassword,
                role: 'admin',
                isVerified: true
            });
            console.log(`Admin user ${adminEmail} created successfully.`);
        }

        process.exit(0);
    } catch (err) {
        console.error('Error seeding admin:', err);
        process.exit(1);
    }
}

seedAdmin();
