import mongoose from 'mongoose';
import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';

dotenv.config();

const userSchema = new mongoose.Schema({
  name: String,
  email: String,
  password: String,
  role: String
});
const User = mongoose.model('User', userSchema);

async function main() {
  const uri = process.env.MONGODB_ATLAS_URI || process.env.MONGODB_URI;
  const newPassword = process.env.ADMIN_INITIAL_PASSWORD;
  if (!uri || !newPassword) {
    console.error("MONGODB_ATLAS_URI and ADMIN_INITIAL_PASSWORD are required in environment variables.");
    process.exit(1);
  }

  await mongoose.connect(uri);
  console.log("Connected to MongoDB");

  const adminEmail = process.env.ADMIN_EMAIL || 'admin@uwo24.com';
  const hashedPassword = await bcrypt.hash(newPassword, 10);

  let admin = await User.findOne({ email: adminEmail });
  if (admin) {
    console.log("Found admin. Resetting password from ADMIN_INITIAL_PASSWORD...");
    admin.password = hashedPassword;
    await admin.save();
    console.log("Admin password reset successfully.");
  } else {
    console.log("Admin not found. Creating...");
    admin = new User({
        name: 'Admin',
        email: adminEmail,
        password: hashedPassword,
        role: 'admin'
    });
    await admin.save();
    console.log(`Created ${adminEmail} successfully.`);
  }
  process.exit(0);
}

main().catch(console.error);
