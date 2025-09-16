import express from 'express';

const app = express();
const port = 3116;

app.get('/', (req, res) => {
  res.send('Multiplayer Sound Box Server');
});

app.listen(port, () => {
  console.log(`Server is running at http://localhost:${port}`);
});

