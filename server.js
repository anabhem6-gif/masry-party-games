require('dotenv').config(); 
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const axios = require('axios'); 

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));

const rooms = {};

// 💡 فلتر الإجابات للقنبلة
function normalizeArabic(text) {
    if(!text) return '';
    return text.toString().replace(/[أإآا]/g, 'ا').replace(/ة/g, 'ه').replace(/[^\w\s\u0600-\u06FF0-9]/g, '').trim().toLowerCase();
}

// 🤖 1. الذكاء الاصطناعي للقنبلة (أسئلة وإجابات)
async function fetchAIBombQuestions() {
    try {
        const apiKey = process.env.GEMINI_API_KEY;
        const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;
        const promptText = `أنت صانع ألعاب. قم بتأليف 15 سؤال معلومات عامة أو ألغاز مصرية سهلة جداً وإجابتها "كلمة واحدة فقط".
        أرجع الرد على شكل مصفوفة JSON فقط لا غير، بهذا التنسيق:[{"q": "عاصمة مصر؟", "a": "القاهرة"}] لا تكتب أي نص آخر.`;
        const response = await axios.post(url, { contents: [{ parts:[{ text: promptText }] }] });
        let text = response.data.candidates[0].content.parts[0].text;
        text = text.replace(/```json/g, '').replace(/```/g, '').trim();
        return JSON.parse(text);
    } catch (error) {
        return[ {"q": "عاصمة مصر؟", "a": "القاهرة"}, {"q": "لون الموز؟", "a": "اصفر"} ];
    }
}

// 🤖 2. الذكاء الاصطناعي للجاسوس (كلمة السر)
async function fetchAISpyWord() {
    try {
        const apiKey = process.env.GEMINI_API_KEY;
        const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;
        const promptText = `أنت صانع ألعاب. قم باختيار كلمة سر للعبة الجاسوس (برا السالفة) من الثقافة المصرية (أكلة، مكان، ممثل، الخ).
        أرجع الرد على شكل JSON فقط بهذا التنسيق: {"category": "أكلة شعبية", "word": "كشري"} لا تكتب أي نص آخر.`;
        const response = await axios.post(url, { contents: [{ parts:[{ text: promptText }] }] });
        let text = response.data.candidates[0].content.parts[0].text;
        text = text.replace(/```json/g, '').replace(/```/g, '').trim();
        return JSON.parse(text);
    } catch (error) {
        return { category: "مكان مشهور", word: "الاهرامات" };
    }
}

// ⏱️ دالة تشغيل دور القنبلة
function startBombTurn(roomCode, nextPlayer, questionObj) {
    const room = rooms[roomCode];
    room.currentHolder = nextPlayer;
    room.currentQuestion = questionObj; 
    let timeLeft = 15; 

    io.to(roomCode).emit('bombNewTurn', { playerId: nextPlayer.id, playerName: nextPlayer.name, question: questionObj.q });
    if(room.timerInterval) clearInterval(room.timerInterval);
    io.to(roomCode).emit('timerTick', timeLeft);
    
    room.timerInterval = setInterval(() => {
        timeLeft--;
        io.to(roomCode).emit('timerTick', timeLeft);
        if (timeLeft <= 0) {
            clearInterval(room.timerInterval);
            io.to(roomCode).emit('bombExploded', { loser: nextPlayer, correctAnswer: questionObj.a });
        }
    }, 1000);
}

io.on('connection', (socket) => {
    
    socket.on('createRoom', () => {
        const roomCode = Math.floor(1000 + Math.random() * 9000).toString();
        // تأسيس الغرفة بكل المتغيرات للعبتين
        rooms[roomCode] = { 
            admin: socket.id, players:[], 
            bombPasses: 0, bombQuestions:[], currentHolder: null, currentQuestion: null, timerInterval: null,
            spyWord: null, spyCategory: null, theSpy: null, votes: {} 
        };
        socket.join(roomCode);
        socket.emit('roomCreated', roomCode);
    });

    socket.on('joinRoom', (data) => {
        const { playerName, roomCode } = data;
        if(rooms[roomCode]) {
            rooms[roomCode].players.push({ id: socket.id, name: playerName });
            socket.join(roomCode);
            io.to(roomCode).emit('playerJoined', playerName);
        }
    });

    // ==========================================
    // 💣 منطق لعبة القنبلة
    // ==========================================
    socket.on('startBombGame', async (roomCode) => {
        const room = rooms[roomCode];
        if(room && room.players.length > 0) {
            io.to(roomCode).emit('showLoading', 'جاري تحضير الأسئلة من الذكاء الاصطناعي... 🤖');
            room.bombQuestions = await fetchAIBombQuestions();
            room.bombPasses = 0; 
            const firstPlayer = room.players[Math.floor(Math.random() * room.players.length)];
            const firstQuestion = room.bombQuestions[0];
            io.to(roomCode).emit('bombGameStarted');
            startBombTurn(roomCode, firstPlayer, firstQuestion);
        }
    });

    socket.on('submitBombAnswer', (data) => {
        const { roomCode, answer } = data;
        const room = rooms[roomCode];
        if (!room || room.currentHolder.id !== socket.id) return;

        const correctAnswer = normalizeArabic(room.currentQuestion.a);
        const userAnswer = normalizeArabic(answer);

        if (userAnswer === correctAnswer) {
            clearInterval(room.timerInterval);
            socket.emit('bombSafe');
            room.bombPasses += 1; 
            
            if (room.bombPasses % 10 === 0) {
                fetchAIBombQuestions().then(newQs => { room.bombQuestions = room.bombQuestions.concat(newQs); });
            }
            
            let otherPlayers = room.players.filter(p => p.id !== socket.id);
            if(otherPlayers.length === 0) otherPlayers = room.players;
            
            const nextPlayer = otherPlayers[Math.floor(Math.random() * otherPlayers.length)];
            let nextQuestion = room.bombQuestions[room.bombPasses] || room.bombQuestions[Math.floor(Math.random() * room.bombQuestions.length)];
            startBombTurn(roomCode, nextPlayer, nextQuestion);
        } else {
            socket.emit('bombWrongAnswer');
        }
    });

    // ==========================================
    // 🕵️‍♂️ منطق لعبة الجاسوس
    // ==========================================
    socket.on('startSpyGame', async (roomCode) => {
        const room = rooms[roomCode];
        if(room && room.players.length > 2) { // الجاسوس محتاجة 3 لاعبين عالأقل
            io.to(roomCode).emit('showLoading', 'بندور على كلمة سر مناسبة... 🤫');
            
            const aiData = await fetchAISpyWord();
            room.spyWord = aiData.word;
            room.spyCategory = aiData.category;
            room.votes = {}; // تصفير التصويت
            
            // اختيار الجاسوس
            room.theSpy = room.players[Math.floor(Math.random() * room.players.length)];

            io.to(roomCode).emit('spyGameStarted');

            // توزيع الأدوار
            room.players.forEach(p => {
                if(p.id === room.theSpy.id) {
                    io.to(p.id).emit('spyRole', { isSpy: true, category: room.spyCategory });
                } else {
                    io.to(p.id).emit('spyRole', { isSpy: false, category: room.spyCategory, word: room.spyWord });
                }
            });

            // مؤقت المناقشة (120 ثانية = دقيقتين)
            let discussionTime = 120;
            if(room.timerInterval) clearInterval(room.timerInterval);
            io.to(roomCode).emit('timerTick', discussionTime);

            room.timerInterval = setInterval(() => {
                discussionTime--;
                io.to(roomCode).emit('timerTick', discussionTime);
                if(discussionTime <= 0) {
                    clearInterval(room.timerInterval);
                    io.to(roomCode).emit('startVoting', room.players); // وقت التصويت
                }
            }, 1000);
        } else {
            socket.emit('errorMsg', 'لعبة الجاسوس محتاجة 3 لاعبين على الأقل يا ريس!');
        }
    });

    socket.on('skipSpyTimer', (roomCode) => { // لو الآدمن زهق وعايز يصوت بدري
        const room = rooms[roomCode];
        if(room && room.timerInterval) {
            clearInterval(room.timerInterval);
            io.to(roomCode).emit('startVoting', room.players);
        }
    });

    socket.on('submitSpyVote', (data) => {
        const { roomCode, suspectId } = data;
        const room = rooms[roomCode];
        if(!room) return;

        room.votes[socket.id] = suspectId;

        // لو كل اللاعبين صوتوا، نطلع النتيجة
        if(Object.keys(room.votes).length >= room.players.length) {
            let voteCounts = {};
            for (let v in room.votes) {
                voteCounts[room.votes[v]] = (voteCounts[room.votes[v]] || 0) + 1;
            }
            
            // نجيب أكتر واحد اتصوت له
            let maxVotes = 0;
            let votedOutId = null;
            for (let id in voteCounts) {
                if(voteCounts[id] > maxVotes) { maxVotes = voteCounts[id]; votedOutId = id; }
            }

            const votedOutPlayer = room.players.find(p => p.id === votedOutId);
            const spyCaught = (votedOutId === room.theSpy.id); // هل مسكوا الجاسوس الصح؟

            io.to(roomCode).emit('spyResults', { 
                spy: room.theSpy, 
                votedOut: votedOutPlayer, 
                spyCaught: spyCaught, 
                word: room.spyWord 
            });
        }
    });

});

const PORT = 3000;
server.listen(PORT, '0.0.0.0', () => { console.log(`🚀 السيرفر شغال وزي الفل على بورت ${PORT}`); });