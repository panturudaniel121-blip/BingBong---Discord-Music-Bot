require("dotenv").config();
const { Client, GatewayIntentBits } = require("discord.js");
const { TOKEN } = require("./config");
const { handleButton } = require("./buttons");
const { handleCommand } = require("./commands");

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
  ],
});

client.once("clientReady", () => {
  console.log(`Conectat ca ${client.user.tag}`);
});

client.on("interactionCreate", handleButton);
client.on("messageCreate", handleCommand);

client.login(TOKEN);