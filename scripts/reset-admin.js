const mongoose = require('../api/node_modules/mongoose');
const bcrypt = require('../api/node_modules/bcryptjs');

async function setPassword() {
  await mongoose.connect('mongodb://127.0.0.1:47017/PosnicPro');
  const passwordPlain = '123456';
  const base64Pass = Buffer.from(passwordPlain).toString('base64');
  const hash = await bcrypt.hash(base64Pass, 12);
  
  const result = await mongoose.connection.db.collection('users').updateOne(
    { email: 'socially@gmail.com' },
    { $set: { password: hash } }
  );
  console.log('Password updated for socially@gmail.com:', result.modifiedCount);
  
  // Also verify with passwordMatches
  const { passwordMatches } = require('../api/src/utils/password-match');
  const matches = await passwordMatches(passwordPlain, hash);
  console.log('Password verification check:', matches ? 'SUCCESS' : 'FAILED');
  
  process.exit(0);
}

setPassword().catch(err => {
  console.error(err);
  process.exit(1);
});
