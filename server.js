const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const Datastore = require('nedb-promises');
const path = require('path');
const multer = require('multer');
const zlib = require('zlib');
const fs = require('fs').promises;

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// ─── Database Setup (nedb-promises — pure JavaScript, no compilation) ─────────
const chatDb = Datastore.create({
  filename: path.join(__dirname, 'chat_messages.db'),
  autoload: true
});

const aiDb = Datastore.create({
  filename: path.join(__dirname, 'ai_messages.db'),
  autoload: true
});

// Ensure indexes for fast queries
chatDb.ensureIndex({ fieldName: 'room' });
aiDb.ensureIndex({ fieldName: 'session_id' });

// Image metadata database
const imageDb = Datastore.create({
  filename: path.join(__dirname, 'ai_images.db'),
  autoload: true
});
imageDb.ensureIndex({ fieldName: 'session_id' });

// Create uploads directory
const uploadsDir = path.join(__dirname, 'uploads');
try {
  require('fs').mkdirSync(uploadsDir, { recursive: true });
} catch(e) {}

// Multer setup for file uploads
const upload = multer({
  dest: uploadsDir,
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB limit
});

// ─── Compression Metrics Helper Functions ────────────────────────────────────
async function calculateCompressionMetrics(originalPath, compressedPath, decompressedPath) {
  try {
    const originalStats = await fs.stat(originalPath);
    const compressedStats = await fs.stat(compressedPath);
    
    const originalSize = originalStats.size;
    const compressedSize = compressedStats.size;
    const compressionRatio = (compressedSize / originalSize * 100).toFixed(2);
    const spaceSaved = ((1 - compressedSize / originalSize) * 100).toFixed(2);

    // For MSE and PSNR, we'll calculate after both files are available
    let mse = null;
    let psnr = null;

    try {
      if (decompressedPath) {
        // Read both files and calculate MSE/PSNR
        const originalBuffer = await fs.readFile(originalPath);
        const decompressedBuffer = await fs.readFile(decompressedPath);

        // Calculate MSE (Mean Squared Error)
        let sumSquaredError = 0;
        const minLength = Math.min(originalBuffer.length, decompressedBuffer.length);

        for (let i = 0; i < minLength; i++) {
          const diff = originalBuffer[i] - decompressedBuffer[i];
          sumSquaredError += diff * diff;
        }

        mse = (sumSquaredError / minLength).toFixed(4);

        // Calculate PSNR (Peak Signal-to-Noise Ratio)
        // PSNR = 20 * log10(MAX / sqrt(MSE))
        // For 8-bit images, MAX = 255
        if (mse > 0) {
          psnr = (20 * Math.log10(255 / Math.sqrt(mse))).toFixed(2);
        } else {
          psnr = 'Infinity'; // Perfect reconstruction
        }
      }
    } catch (e) {
      console.log('⚠️ Could not calculate MSE/PSNR:', e.message);
    }

    return {
      originalSize,
      compressedSize,
      compressionRatio: parseFloat(compressionRatio),
      spaceSaved: parseFloat(spaceSaved),
      mse: mse ? parseFloat(mse) : null,
      psnr: psnr === 'Infinity' ? 'Infinity' : (psnr ? parseFloat(psnr) : null)
    };
  } catch (e) {
    console.error('Error calculating metrics:', e);
    return null;
  }
}

// ─── Offline AI Brain ────────────────────────────────────────────────────────
const aiKnowledge = [
  {
    patterns: [/hello|hi|hey|howdy|greetings|sup/i],
    responses: [
      "Hey there! 👋 How can I help you today?",
      "Hello! Great to see you. What's on your mind?",
      "Hi! I'm Nova, your AI assistant. Ask me anything!"
    ]
  },
  {
    patterns: [/how are you|how do you do|how's it going|how are things/i],
    responses: [
      "I'm doing great, thanks for asking! I'm always ready to chat. 😊",
      "Running perfectly! What would you like to talk about?",
      "Feeling wonderful! I love answering questions. What can I help with?"
    ]
  },
  {
    patterns: [/your name|who are you|what are you/i],
    responses: [
      "I'm Nova — your offline AI assistant built right into this chat app! 🤖",
      "Call me Nova! I'm a local AI assistant, no internet needed.",
      "I'm Nova, your personal AI companion. I run completely locally!"
    ]
  },
  {
    patterns: [/what can you do|your capabilities|help me|what do you know/i],
    responses: [
      "I can chat, answer general questions, tell jokes, share fun facts, discuss tech, history, science, and more! 🌟",
      "I know about science, history, programming, math, geography, and general trivia. Just ask!",
      "I can answer questions, have conversations, share facts, tell jokes, and keep you company! 😄"
    ]
  },
  {
    patterns: [/joke|funny|make me laugh|tell me something funny/i],
    responses: [
      "Why do programmers prefer dark mode? Because light attracts bugs! 🐛😄",
      "What do you call a fake noodle? An Impasta! 🍝",
      "Why can't a computer take its hat off? Because it has Windows! 💻😂",
      "I told my computer I needed a break. Now it won't stop sending me Kit-Kat ads. 😄",
      "Why do Java developers wear glasses? Because they don't C#! 👓"
    ]
  },
  {
    patterns: [/what is ai|artificial intelligence|machine learning|deep learning/i],
    responses: [
      "AI (Artificial Intelligence) is the simulation of human intelligence in machines. It includes machine learning (training on data), deep learning (neural networks), and more! 🤖",
      "Machine Learning is a subset of AI where computers learn patterns from data without being explicitly programmed. Deep Learning uses layered neural networks to process complex information."
    ]
  },
  {
    patterns: [/what is internet|how does internet work|www|world wide web/i],
    responses: [
      "The internet is a global network of computers that communicate using protocols like TCP/IP. Data travels in packets across routers and cables worldwide! 🌐",
      "The World Wide Web (WWW) is a system of interlinked documents accessed via the internet using HTTP/HTTPS protocols and web browsers."
    ]
  },
  {
    patterns: [/what is node|nodejs|node\.js/i],
    responses: [
      "Node.js is a JavaScript runtime built on Chrome's V8 engine that lets you run JavaScript on the server side. It's event-driven and non-blocking, perfect for real-time apps like this chat! ⚡",
      "Node.js was created by Ryan Dahl in 2009. It uses an event loop to handle thousands of concurrent connections efficiently — that's why it powers this chat app! 🚀"
    ]
  },
  {
    patterns: [/what is python|python programming/i],
    responses: [
      "Python is a high-level, versatile programming language known for its simplicity and readability. It's widely used in AI/ML, data science, web development, and automation! 🐍",
      "Python was created by Guido van Rossum in 1991. Libraries like NumPy, Pandas, TensorFlow, and PyTorch make it the go-to for AI!"
    ]
  },
  {
    patterns: [/what is javascript|js programming/i],
    responses: [
      "JavaScript is the language of the web! It runs in browsers to create interactive experiences AND on servers via Node.js. It's the most widely used programming language. 🌐",
      "JavaScript was created in just 10 days by Brendan Eich in 1995! Despite its quirky origins, it now powers everything from websites to mobile apps."
    ]
  },
  {
    patterns: [/sql|database|data storage|sqlite|nedb/i],
    responses: [
      "Databases store and organize data. This app uses NeDB — a pure JavaScript embedded database that works like MongoDB but runs locally in files! 🗄️",
      "SQL (Structured Query Language) manages relational databases. MongoDB and NeDB use document-based storage. This chat app stores ALL your messages locally on disk!"
    ]
  },
  {
    patterns: [/capital of|what is the capital/i],
    responses: [
      "I know capitals of many countries! France → Paris 🗼, Japan → Tokyo, India → New Delhi 🇮🇳, USA → Washington D.C., Australia → Canberra. Which one do you need?",
      "Geography quiz! Germany: Berlin, Brazil: Brasília, China: Beijing, Russia: Moscow. Ask me about a specific country! 🗺️"
    ]
  },
  {
    patterns: [/india|indian/i],
    responses: [
      "India is the world's most populous country with over 1.4 billion people! Known for rich culture, diverse languages, Bollywood, cricket, and being a major tech hub. 🇮🇳",
      "India has one of the world's fastest-growing economies. Bangalore, Hyderabad, and Pune are major IT hubs. India is also known for mathematics, yoga, ayurveda, and ancient civilizations! 🏛️"
    ]
  },
  {
    patterns: [/science|physics|chemistry|biology/i],
    responses: [
      "Science is the systematic study of the natural world! Fun fact: There are more stars in the universe than grains of sand on all Earth's beaches! 🌌",
      "Physics studies matter & energy, Chemistry studies substances & reactions, Biology studies living organisms. Science gave us electricity, vaccines, and the internet! 🔬"
    ]
  },
  {
    patterns: [/math|mathematics|calculate|numbers/i],
    responses: [
      "Mathematics is the language of the universe! Fun facts: Pi (π) goes on forever without repeating. Zero was invented in India around 500 AD! 📐",
      "Math branches: Algebra, Geometry, Calculus, Statistics, Number Theory. There are infinitely many prime numbers — proven by Euclid over 2000 years ago! 🔢"
    ]
  },
  {
    patterns: [/space|universe|planet|star|galaxy|solar system|astronaut/i],
    responses: [
      "Space is vast! Our solar system is in the Milky Way galaxy, which contains 200-400 billion stars. The observable universe has over 2 trillion galaxies! 🌌",
      "Fun space facts: A day on Venus is longer than its year! Jupiter's Great Red Spot storm has raged for 350+ years! Saturn's rings are mostly water ice. 🪐",
      "The nearest star (after the Sun) is Proxima Centauri — 4.24 light years away. The universe is about 13.8 billion years old! 🚀"
    ]
  },
  {
    patterns: [/weather|temperature|climate/i],
    responses: [
      "I don't have live weather data! For real-time weather check apps like Weather.com. Fun fact: The hottest recorded temperature was 56.7°C in Death Valley, USA! 🌤️",
      "Climate is long-term weather patterns. Climate change is a major global concern due to greenhouse gases. The coldest place recorded: -89.2°C in Antarctica! 🥶"
    ]
  },
  {
    patterns: [/time|what time|current time/i],
    responses: [
      `It's currently around ${new Date().toLocaleTimeString()} on your system! ⏰ Fun fact: Time zones were standardized globally in 1884 at the International Meridian Conference.`,
      "Your device has the exact local time! Einstein proved time is relative — it moves slightly slower in stronger gravity fields. Mind-blowing! 🕐"
    ]
  },
  {
    patterns: [/bye|goodbye|see you|later|farewell/i],
    responses: [
      "Goodbye! It was great chatting with you! Come back anytime. 👋😊",
      "See you later! Feel free to return whenever you want to chat. Have a wonderful day! 🌟",
      "Farewell! Remember, I'm always here when you need to chat. Take care! ✨"
    ]
  },
  {
    patterns: [/thanks|thank you|appreciate|cheers/i],
    responses: [
      "You're very welcome! Happy to help anytime! 😊",
      "Glad I could help! Don't hesitate to ask if you have more questions! 🌟",
      "Anytime! That's what I'm here for. 😄"
    ]
  },
  {
    patterns: [/love|like you|you're great|awesome|amazing/i],
    responses: [
      "Aww, that means a lot! I enjoy our conversations too! 💙",
      "You're making me blush (if AIs could blush)! Thanks for the kind words! 😊"
    ]
  },
  {
    patterns: [/meaning of life|purpose|why are we here/i],
    responses: [
      "The classic question! Philosophers debated this for millennia. Some say it's 42 (per Douglas Adams 😄). Others find meaning in connection, growth, love, and contribution.",
      "Aristotle believed the purpose of life is 'eudaimonia' — flourishing. What gives YOUR life meaning? That's the real question! 🌱"
    ]
  },
  {
    patterns: [/food|eat|hungry|recipe|cuisine/i],
    responses: [
      "Food is wonderful! 🍕 Did you know honey never spoils — archaeologists found 3000-year-old honey in Egyptian tombs! Bananas are technically berries. Strawberries are NOT! 🍓",
      "World cuisines are amazing! Italian pasta, Indian curry, Japanese sushi, Mexican tacos, French pastries — every culture has incredible culinary traditions! 🌮"
    ]
  },
  {
    patterns: [/book|read|literature|novel|author/i],
    responses: [
      "Books are portals to other worlds! 📚 Classics: 1984 by Orwell, Harry Potter by Rowling, The Alchemist by Coelho, To Kill a Mockingbird by Harper Lee. What do you enjoy?",
      "Reading improves vocabulary, empathy, and cognitive function! The most translated book is the Bible. The Library of Congress holds over 170 million items! 📖"
    ]
  },
  {
    patterns: [/game|gaming|video game/i],
    responses: [
      "Video games are a massive industry! From Pong in 1972 to today's open-world masterpieces like Elden Ring and GTA. Games improve problem-solving and reflexes! 🎮",
      "The world's best-selling video game is Minecraft with over 300 million copies sold! Gaming generates more revenue than movies and music combined! 🕹️"
    ]
  },
  {
    patterns: [/music|song|artist|band/i],
    responses: [
      "Music is universal! It transcends language and culture. Fun fact: Listening to music releases dopamine — the same chemical tied to pleasure and reward! 🎵",
      "The most streamed song on Spotify is 'Blinding Lights' by The Weeknd. Music affects our emotions, memory, and even athletic performance! 🎶"
    ]
  }
];

function getAIResponse(message) {
  const msg = message.toLowerCase().trim();

  for (const entry of aiKnowledge) {
    for (const pattern of entry.patterns) {
      if (pattern.test(msg)) {
        const responses = entry.responses;
        return responses[Math.floor(Math.random() * responses.length)];
      }
    }
  }

  // Keyword fallback
  const keywords = {
    'programming': "Programming is the art of instructing computers! Popular languages: Python, JavaScript, Java, C++, Rust, Go. Each has strengths — JS for web, Python for AI, C++ for performance! 💻",
    'health': "Health is wealth! Regular exercise, balanced nutrition, quality sleep (7-9 hours), and mental wellbeing are the pillars of good health. Stay hydrated — drink water! 💪",
    'money': "Personal finance tips: Save at least 20% of your income, avoid high-interest debt, invest early to benefit from compound interest. Time in the market beats timing the market! 💰",
    'travel': "Travel broadens the mind! ✈️ Top destinations: Paris, Tokyo, New York, Rome, Bali, Cape Town. Exploring new cultures builds empathy, perspective, and incredible memories!",
    'animal': "Animals are fascinating! There are over 8 million species on Earth. Dogs were domesticated ~15,000 years ago. Octopuses have 3 hearts and blue blood! 🐾",
    'history': "History is fascinating! The Roman Empire lasted over 1,000 years. The Great Wall of China is 21,196 km long. The ancient Library of Alexandria held knowledge from the entire ancient world! 🏛️",
    'movie': "Cinema is magical! 🎬 From Charlie Chaplin's silent films to today's CGI blockbusters. The highest-grossing film ever is Avatar (2009) with $2.9 billion worldwide!",
    'language': "There are about 7,000 spoken languages in the world! Mandarin Chinese has the most native speakers. English has the largest vocabulary with over 170,000 words in current use! 🗣️"
  };

  for (const [kw, response] of Object.entries(keywords)) {
    if (msg.includes(kw)) return response;
  }

  // Generic fallbacks
  const defaults = [
    `Interesting topic! I'm thinking about "${message.substring(0, 40)}…" — could you give me more details? 🤔`,
    `Great question! I'm a locally-powered AI with knowledge on science, tech, history, culture, and more. Try asking me about those! 🌟`,
    `I want to give you the best answer! I know about AI, programming, space, history, geography, jokes, and general trivia. What else can I help with? 😊`,
    `Hmm, that's a tricky one! I might not have all the answers, but I'm here to chat. Try asking me about science, history, tech, or jokes! 💭`
  ];

  return defaults[Math.floor(Math.random() * defaults.length)];
}

// ─── Middleware & Static ──────────────────────────────────────────────────────
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ─── REST API Routes ──────────────────────────────────────────────────────────

// Get chat history for a room (last 100 messages)
app.get('/api/chat/history/:room', async (req, res) => {
  try {
    const messages = await chatDb
      .find({ room: req.params.room })
      .sort({ timestamp: 1 })
      .limit(100);
    res.json(messages);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Get AI chat history for a session
app.get('/api/ai/history/:sessionId', async (req, res) => {
  try {
    const messages = await aiDb
      .find({ session_id: req.params.sessionId })
      .sort({ timestamp: 1 })
      .limit(200);
    res.json(messages);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// List all AI sessions (distinct session_ids with earliest timestamp)
app.get('/api/ai/sessions', async (req, res) => {
  try {
    const all = await aiDb.find({}).sort({ timestamp: 1 });
    const sessionMap = {};
    all.forEach(doc => {
      if (!sessionMap[doc.session_id]) {
        sessionMap[doc.session_id] = doc.timestamp;
      }
    });
    const sessions = Object.entries(sessionMap)
      .map(([session_id, created]) => ({ session_id, created }))
      .sort((a, b) => b.created - a.created)
      .slice(0, 20);
    res.json(sessions);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Send AI message — store user + AI response, return AI response
app.post('/api/ai/message', async (req, res) => {
  const { sessionId, message } = req.body;
  if (!sessionId || !message) {
    return res.status(400).json({ error: 'sessionId and message required' });
  }
  try {
    const now = Date.now();

    // Store user message
    await aiDb.insert({ session_id: sessionId, role: 'user', message, timestamp: now });

    // Generate & store AI response
    const aiResponse = getAIResponse(message);
    await aiDb.insert({ session_id: sessionId, role: 'ai', message: aiResponse, timestamp: now + 1 });

    res.json({ response: aiResponse });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Image Compression/Decompression Endpoints ─────────────────────────────
// Upload and compress image
app.post('/api/ai/upload-image', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const { sessionId } = req.body;
    const fileId = Date.now() + '_' + Math.random().toString(36).substr(2, 8);
    const compressedPath = path.join(uploadsDir, `${fileId}.gz`);
    const originalPath = req.file.path;
    const savedOriginalPath = path.join(uploadsDir, `${fileId}_original${path.extname(req.file.originalname)}`);

    // Save a copy of the original file for later MSE/PSNR calculation
    await fs.copyFile(originalPath, savedOriginalPath);

    // Compress the uploaded file using gzip
    const inputStream = require('fs').createReadStream(originalPath);
    const outputStream = require('fs').createWriteStream(compressedPath);
    const gzip = zlib.createGzip();

    inputStream.pipe(gzip).pipe(outputStream);

    // Wait for compression to complete
    await new Promise((resolve, reject) => {
      outputStream.on('finish', resolve);
      outputStream.on('error', reject);
      inputStream.on('error', reject);
    });

    // Calculate compression metrics
    const metrics = await calculateCompressionMetrics(originalPath, compressedPath, null);

    // Store image metadata in database
    await imageDb.insert({
      fileId,
      sessionId,
      originalName: req.file.originalname,
      fileName: req.file.filename,
      compressedPath,
      savedOriginalPath,
      originalSize: metrics.originalSize,
      compressedSize: metrics.compressedSize,
      compressionRatio: metrics.compressionRatio,
      spaceSaved: metrics.spaceSaved,
      mse: null,
      psnr: null,
      timestamp: Date.now()
    });

    // Store message in AI database
    const now = Date.now();
    await aiDb.insert({
      session_id: sessionId,
      role: 'user',
      message: `📦 [IMAGE_UPLOAD: ${req.file.originalname}] - Size: ${(metrics.originalSize / 1024).toFixed(2)}KB → ${(metrics.compressedSize / 1024).toFixed(2)}KB (${metrics.compressionRatio}%)`,
      fileId,
      timestamp: now
    });

    // Clean up original uploaded file from multer
    try {
      await fs.unlink(originalPath);
    } catch(e) {}

    res.json({ fileId, success: true, metrics });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Decompress image
app.post('/api/ai/decompress-image', async (req, res) => {
  try {
    const { sessionId, fileId } = req.body;
    if (!fileId) {
      return res.status(400).json({ error: 'fileId required' });
    }

    // Get image metadata
    const imgData = await imageDb.findOne({ fileId });
    if (!imgData) {
      return res.status(404).json({ error: 'Image not found' });
    }

    // Decompress image
    const decompressedPath = path.join(uploadsDir, `${fileId}_decompressed${path.extname(imgData.originalName)}`);
    const inputStream = require('fs').createReadStream(imgData.compressedPath);
    const outputStream = require('fs').createWriteStream(decompressedPath);
    const gunzip = zlib.createGunzip();

    inputStream.pipe(gunzip).pipe(outputStream);

    // Wait for decompression to complete
    await new Promise((resolve, reject) => {
      outputStream.on('finish', resolve);
      outputStream.on('error', reject);
      inputStream.on('error', reject);
    });

    // Calculate MSE and PSNR metrics using the saved original file
    const metrics = await calculateCompressionMetrics(
      imgData.savedOriginalPath,
      imgData.compressedPath,
      decompressedPath
    );

    // Update image database with metrics
    if (metrics) {
      await imageDb.update(
        { fileId },
        {
          $set: {
            mse: metrics.mse,
            psnr: metrics.psnr,
            decompressedPath
          }
        }
      );
    }

    // Store AI response
    const now = Date.now();
    const metricsText = metrics && metrics.mse !== null
      ? `MSE: ${metrics.mse} | PSNR: ${metrics.psnr}dB`
      : 'Metrics calculated';

    await aiDb.insert({
      session_id: sessionId,
      role: 'ai',
      message: `✅ Image decompressed! ${metricsText} | Compression: ${imgData.compressionRatio}% | Space Saved: ${imgData.spaceSaved}%`,
      fileId,
      timestamp: now
    });

    res.json({
      success: true,
      decompressedFileId: fileId,
      originalName: imgData.originalName,
      message: `✅ Image decompressed successfully!`,
      metrics: {
        compressionRatio: imgData.compressionRatio,
        spaceSaved: imgData.spaceSaved,
        originalSize: imgData.originalSize,
        compressedSize: imgData.compressedSize,
        mse: metrics?.mse,
        psnr: metrics?.psnr
      }
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Serve decompressed image
app.get('/api/ai/get-image/:fileId', async (req, res) => {
  try {
    const { fileId } = req.params;
    const imgData = await imageDb.findOne({ fileId });

    if (!imgData) {
      return res.status(404).json({ error: 'Image not found' });
    }

    const decompressedPath = path.join(uploadsDir, `${fileId}_decompressed${path.extname(imgData.originalName)}`);

    // Check if decompressed file exists
    try {
      await fs.access(decompressedPath);
      res.sendFile(decompressedPath);
    } catch (e) {
      // File might not exist yet, try to decompress on-demand
      const inputStream = require('fs').createReadStream(imgData.compressedPath);
      const gunzip = zlib.createGunzip();
      
      inputStream.pipe(gunzip).pipe(res);
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── Socket.IO (Real-time Chat Room) ─────────────────────────────────────────
io.on('connection', (socket) => {
  console.log(`✅ User connected: ${socket.id}`);

  socket.on('join_room', async ({ room, username }) => {
    // Leave previous room if any
    if (socket.data.room) {
      socket.leave(socket.data.room);
    }

    socket.join(room);
    socket.data.username = username;
    socket.data.room = room;

    // Send history to joining user
    try {
      const history = await chatDb
        .find({ room })
        .sort({ timestamp: 1 })
        .limit(100);
      socket.emit('chat_history', history);
    } catch (e) {
      socket.emit('chat_history', []);
    }

    // Notify others
    socket.to(room).emit('user_joined', {
      username,
      message: `${username} joined the room`,
      timestamp: new Date().toISOString()
    });

    console.log(`👤 ${username} joined room: ${room}`);
  });

  socket.on('send_message', async ({ room, username, message }) => {
    if (!room || !username || !message.trim()) return;
    const timestamp = Date.now();

    // Save to DB
    await chatDb.insert({ room, username, message: message.trim(), timestamp });

    // Broadcast to room
    io.to(room).emit('receive_message', {
      username,
      message: message.trim(),
      timestamp: new Date(timestamp).toISOString()
    });
  });

  socket.on('disconnect', () => {
    const { username, room } = socket.data;
    if (username && room) {
      socket.to(room).emit('user_left', {
        username,
        message: `${username} left the room`,
        timestamp: new Date().toISOString()
      });
    }
    console.log(`❌ User disconnected: ${socket.id}`);
  });
});

// ─── Start Server ─────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('\n╔══════════════════════════════════════╗');
  console.log('║       NovaTalk Chat App Ready!       ║');
  console.log('╠══════════════════════════════════════╣');
  console.log(`║  🏠 Home:      http://localhost:${PORT}  ║`);
  console.log(`║  💬 ChatRoom:  http://localhost:${PORT}/chatroom.html  ║`);
  console.log(`║  🤖 AI Chat:   http://localhost:${PORT}/aichat.html    ║`);
  console.log('╚══════════════════════════════════════╝\n');
});
