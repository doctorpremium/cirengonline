const express = require('express');
const cors = require('cors');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const multer = require('multer');

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

console.log('Server start');
console.log('CWD       :', process.cwd());
console.log('__dirname :', __dirname);

const storage = multer.memoryStorage();
const upload = multer({ storage });

function runYtDlp(args) {
  return new Promise((resolve, reject) => {
    const isWindows = process.platform === 'win32';
    const ytDlpDir = path.join(__dirname, '..', 'yt-dlp-2025.11.12', 'yt-dlp-2025.11.12');
    console.log('--- runYtDlp ---');
    console.log('platform :', process.platform);
    console.log('args     :', args);
    const pythonMain = path.join(ytDlpDir, 'yt_dlp', '__main__.py');
    const binaryPath = path.join(ytDlpDir, 'yt-dlp');
    const candidates = [];
    if (isWindows) {
      candidates.push({ cmd: 'python', args: ['-m', 'yt_dlp', ...args], cwd: undefined });
      candidates.push({ cmd: 'python', args: [pythonMain, ...args], cwd: ytDlpDir });
    } else {
      candidates.push({ cmd: 'python3', args: ['-m', 'yt_dlp', ...args], cwd: undefined });
      candidates.push({ cmd: 'yt-dlp', args, cwd: undefined });
      if (fs.existsSync(binaryPath)) {
        candidates.push({ cmd: binaryPath, args, cwd: ytDlpDir });
      } else {
        candidates.push({ cmd: 'python3', args: [pythonMain, ...args], cwd: ytDlpDir });
      }
    }
    let lastError;
    function tryNext(i) {
      if (i >= candidates.length) {
        reject(lastError || new Error('No yt-dlp candidate could be executed'));
        return;
      }
      const c = candidates[i];
      console.log('Command  :', c.cmd);
      console.log('Cmd args :', c.args.join(' '));
      if (c.cwd) console.log('CWD      :', c.cwd);
      const child = spawn(c.cmd, c.args, { stdio: ['pipe', 'pipe', 'pipe'], shell: false, cwd: c.cwd });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (data) => {
        const text = data.toString();
        stdout += text;
        console.log('[yt-dlp stdout]', text.trim());
      });
      child.stderr.on('data', (data) => {
        const text = data.toString();
        stderr += text;
        console.error('[yt-dlp stderr]', text.trim());
      });
      child.on('close', (code) => {
        console.log('yt-dlp exit code:', code);
        if (code === 0) {
          resolve(stdout);
        } else {
          lastError = new Error(`yt-dlp failed with code ${code}: ${stderr || 'no stderr'}`);
          console.error(lastError.message);
          tryNext(i + 1);
        }
      });
      child.on('error', (error) => {
        lastError = error;
        console.error('yt-dlp spawn error:', error);
        tryNext(i + 1);
      });
    }
    tryNext(0);
  });
}

app.post('/api/video-info', express.json(), async (req, res) => {
  console.log('--- /api/video-info ---');
  console.log('Body:', req.body);

  try {
    const { url } = req.body || {};
    if (!url) {
      console.log('URL kosong / tidak dikirim');
      return res.status(400).json({ error: 'URL is required' });
    }

    console.log('Ambil info video untuk URL:', url);

    const args = [
      '-J',
      '--no-warnings',
      url
    ];

    const raw = await runYtDlp(args);
    let videoInfo;
    try {
      videoInfo = JSON.parse(raw.trim());
    } catch (e) {
      console.warn('Gagal parse JSON langsung, coba per-baris. Error:', e.message);
      const lines = raw.trim().split(/\r?\n/).reverse();
      for (const line of lines) {
        try {
          videoInfo = JSON.parse(line.trim());
          break;
        } catch {}
      }
      if (!videoInfo) {
        throw new Error('Invalid JSON output from yt-dlp');
      }
    }

    const formats = (videoInfo.formats || []).map((format) => ({
      format_id: format.format_id,
      ext: format.ext,
      resolution: format.resolution || (format.height ? `${format.height}p` : (format.format_note || '')),
      filesize: format.filesize ?? null,
      filesize_approx: format.filesize_approx ?? null,
      vcodec: format.vcodec ?? 'none',
      acodec: format.acodec ?? 'none',
      url: format.url
    }));

    console.log('Berhasil ambil info video, kirim ke frontend');

    res.json({
      title: videoInfo.title,
      description: videoInfo.description,
      thumbnail: videoInfo.thumbnail,
      duration: videoInfo.duration,
      formats,
      uploader: videoInfo.uploader,
      upload_date: videoInfo.upload_date,
      view_count: videoInfo.view_count,
      like_count: videoInfo.like_count
    });
  } catch (error) {
    console.error('Error getting video info:', error);
    res.status(500).json({
      error: 'Failed to get video information',
      details: error.message
    });
  }
});

app.post('/api/download', express.json(), async (req, res) => {
  try {
    const { url, format_id, output_format } = req.body;
    
    if (!url) {
      return res.status(400).json({ error: 'URL is required' });
    }

    const tempDir = path.join(__dirname, '..', 'temp');
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir);
    }

    const timestamp = Date.now();
    const outputFile = path.join(tempDir, `download_${timestamp}`);
    
    let args = [
      '-f', format_id || 'best',
      '-o', `${outputFile}.%(ext)s`,
      '--no-warnings'
    ];

    if (output_format === 'mp3') {
      args.push('--extract-audio');
      args.push('--audio-format');
      args.push('mp3');
      args.push('--audio-quality');
      args.push('192K');
    }

    args.push(url);

    await runYtDlp(args);

    const downloadedFiles = fs.readdirSync(tempDir).filter(file => 
      file.startsWith(`download_${timestamp}`)
    );

    if (downloadedFiles.length === 0) {
      throw new Error('Download failed - no file created');
    }

    const downloadedFile = path.join(tempDir, downloadedFiles[0]);
    const fileExtension = path.extname(downloadedFile);
    const fileName = `video_${timestamp}${fileExtension}`;

    // Hitung ukuran file untuk Content-Length supaya progress bar bisa akurat di frontend
    const stats = fs.statSync(downloadedFile);
    const fileSize = stats.size;

    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Type', output_format === 'mp3' ? 'audio/mpeg' : 'video/mp4');
    res.setHeader('Content-Length', String(fileSize));

    const fileStream = fs.createReadStream(downloadedFile);
    fileStream.pipe(res);

    fileStream.on('end', () => {
      fs.unlinkSync(downloadedFile);
    });

    fileStream.on('error', (error) => {
      console.error('Error streaming file:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Error streaming file' });
      }
    });

  } catch (error) {
    console.error('Error downloading video:', error);
    if (!res.headersSent) {
      res.status(500).json({ 
        error: 'Failed to download video',
        details: error.message 
      });
    }
  }
});

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Export the Express API for Vercel serverless functions
module.exports = app;

// Only start the server if not in a serverless environment
if (process.env.VERCEL !== '1') {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
}