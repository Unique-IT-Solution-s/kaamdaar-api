import { io } from "socket.io-client";
import "dotenv/config";

const SERVER_URL = process.env.SOCKET_SERVER_URL || "http://localhost:4000";

// Pass the role and access token through environment variables.
const role = process.env.TEST_ROLE;
const accessToken = process.env.TEST_ACCESS_TOKEN;

if (!role || !accessToken) {
  console.error("Please provide TEST_ROLE and TEST_ACCESS_TOKEN.");

  process.exit(1);
}

const socket = io(SERVER_URL, {
  auth: {
    accessToken,
  },
  transports: ["websocket"],
  reconnection: false,
});

console.log("Connecting to Socket.IO server...");
console.log("Testing role:", role);

socket.on("connect", () => {
  console.log("\nSOCKET CONNECTED SUCCESSFULLY");
  console.log("Socket ID:", socket.id);
});

socket.on("customer:connected", (data) => {
  console.log("\nCUSTOMER CONNECTION EVENT:");
  console.log(data);
});

socket.on("provider:connected", (data) => {
  console.log("\nPROVIDER CONNECTION EVENT:");
  console.log(data);
});

socket.on("admin:connected", (data) => {
  console.log("\nADMIN CONNECTION EVENT:");
  console.log(data);
});

socket.on("connect_error", (error) => {
  console.error("\nSOCKET CONNECTION FAILED:");
  console.error(error.message);
});

socket.on("disconnect", (reason) => {
  console.log("\nSOCKET DISCONNECTED:");
  console.log(reason);
});

// Keep the connection open briefly so events can be received.
setTimeout(() => {
  if (socket.connected) {
    console.log("\nClosing test connection...");
    socket.disconnect();
  }

  process.exit(0);
}, 5000);
