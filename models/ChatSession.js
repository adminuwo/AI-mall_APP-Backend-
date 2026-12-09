import mongoose from 'mongoose';


const messageSchema = new mongoose.Schema({
  id: String,
  role: {
    type: String,
    enum: ['user', 'model', 'assistant'],
    required: true
  },
  content: { type: String, required: true },
  timestamp: { type: Number, default: Date.now },
  attachments: [{
    type: { type: String, enum: ['image', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'] },
    url: String,
    name: String
  }],
  imageUrl: String,
  videoUrl: String
});

const chatSessionSchema = new mongoose.Schema({
  sessionId: {
    type: String,
    required: true,
    unique: true,
    index: true
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false
  },
  guestId: {
    type: String,
    index: true,
    required: false
  },
  title: { type: String, default: 'New Chat' },
  messages: [messageSchema],
  isPinned: { type: Boolean, default: false },
  pinnedAt: { type: Date },
  isLocked: { type: Boolean, default: false },
  isArchived: { type: Boolean, default: false },
  projectName: { type: String, default: '' },
  shareId: { type: String, unique: true, sparse: true, index: true },
  isShared: { type: Boolean, default: false },
  sharedAt: { type: Date },
  forkedFromShareId: { type: String, index: true },
  lastModified: { type: Number, default: Date.now },
  detectedMode: { type: String, default: 'NORMAL_CHAT' }
}, { timestamps: true });
const ChatSession = mongoose.model('ChatSession', chatSessionSchema);
export default ChatSession