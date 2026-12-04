const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const morgan = require('morgan');
const path = require('path');

const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');
const { getSchoolProfile } = require('./services/schoolProfile');
const { themeCss } = require('./services/theme');

const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const academicRoutes = require('./routes/academicRoutes');
const classRoutes = require('./routes/classRoutes');
const studentRoutes = require('./routes/studentRoutes');
const parentRoutes = require('./routes/parentRoutes');
const assessmentRoutes = require('./routes/assessmentRoutes');
const attendanceRoutes = require('./routes/attendanceRoutes');
const feeRoutes = require('./routes/feeRoutes');
const announcementRoutes = require('./routes/announcementRoutes');
const settingsRoutes = require('./routes/settingsRoutes');
const auditRoutes = require('./routes/auditRoutes');
const reportRoutes = require('./routes/reportRoutes');
const publicRoutes = require('./routes/publicRoutes');
const timetableRoutes = require('./routes/timetableRoutes');
const financeRoutes = require('./routes/financeRoutes');
const inquiriesRoutes = require('./routes/inquiriesRoutes');
const messageRoutes = require('./routes/messageRoutes');
const exportRoutes = require('./routes/exportRoutes');
const importRoutes = require('./routes/importRoutes');

const app = express();

// Behind a reverse proxy (Render, etc.) in production, so req.ip / rate-limiting see the real client IP.
app.set('trust proxy', 1);

app.use(helmet());
app.use(cors({
  origin: process.env.APP_URL || 'http://localhost:3000',
  credentials: true, // required so the httpOnly auth cookie is sent/accepted
}));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(morgan(process.env.APP_ENV === 'production' ? 'combined' : 'dev'));

// The school's chosen primary colour, as a tiny stylesheet every page loads after style.css. A stylesheet
// (rather than script) keeps it inside the security policy and means no flash of the old colour.
app.get('/theme.css', async (req, res) => {
  let css = '/* default theme */\n';
  try {
    css = themeCss((await getSchoolProfile()).primaryColor);
  } catch (err) { /* database unavailable: the site simply keeps its default colours */ }
  res.type('text/css').set('Cache-Control', 'no-cache').send(css);
});

app.get('/api/health', (req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/academic', academicRoutes);
app.use('/api/classes', classRoutes);
app.use('/api/students', studentRoutes);
app.use('/api/parents', parentRoutes);
app.use('/api/assessments', assessmentRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/fees', feeRoutes);
app.use('/api/announcements', announcementRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/audit-logs', auditRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/timetable', timetableRoutes);
app.use('/api/finance', financeRoutes);
app.use('/api/inquiries', inquiriesRoutes);
app.use('/api/exports', exportRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/import', importRoutes);

// Serve the static public website + portal frontend from the same origin, so the browser
// never has to deal with cross-origin cookies during local development or a single-dyno deploy.
const frontendDir = path.join(__dirname, '..', '..', 'frontend');
app.use(express.static(frontendDir));

app.use('/api', notFoundHandler);
app.use(errorHandler);

module.exports = app;
