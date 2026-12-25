// A regular plant campus. Extend only the remote rows to keep the first room unchanged.
import { writeFileSync } from "node:fs";
const [path, number] = process.argv.slice(2);
const count = Number(number);
if (!path || !Number.isSafeInteger(count) || count < 1) throw Error("Expected output.json and number of placements");
const width = Math.ceil(Math.sqrt(count));
writeFileSync(path, JSON.stringify(Array.from({length:count}, (_,i) => ({
    id: "B" + String(i+1).padStart(5,"0"),
    translation: [112*(i%width),0,90*Math.floor(i/width)],
}))), {flag:"wx"});
