import mongoose from 'mongoose';


const userSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true
    },
    email: {
        type: String,
        required: true,
        unique: true
    },
    password: {
        type: String,
        required: true
    },
    isVerified: {
        type: Boolean,
        default: false
    },
    avatar: {
        type: String,
        default: '/User.jpeg'
    },
    agents: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: "Agent"
    }],
    role: {
        type: String,
        default: "user"
    },
    chatSessions: [{ type: mongoose.Schema.Types.ObjectId, ref: "ChatSession" }],
    verificationCode: { type: Number, select: false },
    isBlocked: {
        type: Boolean,
        default: false
    },
    resetPasswordOTP: { type: String, select: false },
    resetPasswordOTPExpires: { type: Date, select: false },
    resetPasswordToken: { type: String, select: false },
    resetPasswordExpires: { type: Date, select: false },

    // Vendor-specific fields
    isVendor: {
        type: Boolean,
        default: false
    },
    vendorStatus: {
        type: String,
        enum: ['pending', 'approved', 'rejected'],
        default: null
    },
    companyName: {
        type: String,
        trim: true
    },
    companyType: {
        type: String,
        enum: ['Startup', 'SME', 'Enterprise', 'Individual / Freelancer']
    },
    vendorRegisteredAt: {
        type: Date
    },
    vendorApprovedAt: {
        type: Date
    },
    vendorRejectedAt: {
        type: Date
    },
    rejectionReason: {
        type: String,
        trim: true
    },
    bio: {
        type: String,
        trim: true,
        default: ''
    },
    description: {
        type: String,
        trim: true,
        default: ''
    },
    profile: {
        settings: {
            country: { type: String, default: 'India (English)' },
            theme: { type: String, default: 'light' },
            timezone: { type: String, default: 'India (GMT+5:30)' },
            currency: { type: String, default: 'INR (₹)' }
        },
        notifications: {
            email: { type: Boolean, default: true },
            push: { type: Boolean, default: false }
        },
        stats: {
            credits: { type: String, default: "Infinity" },
            intelligenceLevel: { type: String, default: "Level 42" },
            securityStatus: { type: String, default: "Shielded" }
        }
    },
    personalizations: {
        type: Object,
        default: {}
    },
    expoPushTokens: {
        type: [String],
        default: []
    },
    knownDevices: [{
        fingerprint: { type: String, required: true },
        label: { type: String, default: 'Unknown Device' },
        ip: { type: String, default: '' },
        firstSeen: { type: Date, default: Date.now },
        lastSeen: { type: Date, default: Date.now },
        isActive: { type: Boolean, default: true },
        loggedOutAt: { type: Date }
    }],
    lastLogin: {
        type: Date
    },
    chatLockPinHash: {
        type: String,
        select: false
    }

}, { timestamps: true });

userSchema.set('toJSON', {
    transform: (_doc, ret) => {
        delete ret.password;
        delete ret.verificationCode;
        delete ret.resetPasswordOTP;
        delete ret.resetPasswordOTPExpires;
        delete ret.resetPasswordToken;
        delete ret.resetPasswordExpires;
        delete ret.chatLockPinHash;
        delete ret.expoPushTokens;
        delete ret.knownDevices;
        return ret;
    }
});

export default mongoose.model('User', userSchema);