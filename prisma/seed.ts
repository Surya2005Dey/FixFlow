// Demo data. Every demo account uses the password below. Never seed a live system.
//   admin@fixflow.test            owner / admin
//   amit@fixflow.test             technician (AC, Appliance)
//   priya@fixflow.test            technician (Laptop)
//   rahul@fixflow.test            technician (Electrical, AC, Plumbing)
//   neha@fixflow.test             customer
import { db } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth-password";
import * as flow from "../src/lib/workflow";

export const DEMO_PASSWORD = "demo1234";

async function main() {
  if (process.env.NODE_ENV === "production" || process.env.APP_URL?.startsWith("https://"))
    throw new Error("Refusing to seed demo accounts on a live system.");
  if (await db.user.findFirst({ where: { email: "admin@fixflow.test" } })) {
    console.log("Demo data already exists, nothing to do.");
    return;
  }
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const user = (name: string, email: string, phone: string, role: string, skills = "", area = "") =>
    db.user.create({ data: { name, email, phone, role, skills, area, passwordHash, phoneVerifiedAt: new Date() } });

  await user("Ravi Kumar", "admin@fixflow.test", "9000000001", "ADMIN");
  const amit = await user("Amit Das", "amit@fixflow.test", "9000000002", "TECHNICIAN", "AC,Appliance", "Salt Lake");
  const priya = await user("Priya Sen", "priya@fixflow.test", "9000000003", "TECHNICIAN", "Laptop", "Park Street");
  const rahul = await user("Rahul Roy", "rahul@fixflow.test", "9000000004", "TECHNICIAN", "Electrical,AC,Plumbing", "New Town");
  const neha = await user("Neha Sharma", "neha@fixflow.test", "9000000005", "CUSTOMER");

  type Seed = [string, string, string, string, string, typeof amit, number, number, number, string];
  // category, brand, title, description, area, technician, labour ₹, part ₹, days ago, part name
  const done: Seed[] = [
    ["AC", "Voltas", "AC not cooling", "Blows warm air after 10 minutes.", "Salt Lake", amit, 600, 1800, 150, "Run capacitor"],
    ["Laptop", "HP", "Laptop not charging", "Charging light does not turn on.", "Park Street", priya, 500, 1400, 122, "DC jack"],
    ["Electrical", "Havells", "Frequent power trips", "Main breaker trips at night.", "New Town", rahul, 450, 700, 95, "MCB 32A"],
    ["Appliance", "LG", "Washing machine noise", "Loud noise while spinning.", "Salt Lake", amit, 550, 950, 66, "Drum bearing"],
    ["AC", "Daikin", "Water leaking from AC", "Indoor unit drips water.", "New Town", rahul, 700, 300, 40, "Drain pipe"],
    ["Laptop", "Dell", "Screen flickering", "Display flickers when moved.", "Park Street", priya, 800, 3200, 21, "Display cable"],
    ["AC", "Blue Star", "AC service and gas refill", "Yearly service, cooling is weak.", "Salt Lake", amit, 500, 2200, 6, "Refrigerant R32"],
  ];
  const ratings = [5, 4, 5, 3, 4, 5, 5];

  const request = (category: string, brand: string, title: string, description: string, area: string, customerId?: string, i = 0) =>
    flow.createRequest({
      customerId,
      name: ["Arjun Mehta", "Sara Ali", "Vikram Bose", "Ananya Ghosh"][i % 4],
      email: `customer${i}@fixflow.test`,
      phone: `98300000${String(10 + i)}`,
      category,
      brand,
      title,
      description,
      area,
      address: `${12 + i} Lake View Road, ${area}, Kolkata`,
      preferredTime: "Morning",
    });
  const quote = (jobId: string, labour: number, part: number, partName: string) =>
    flow.sendQuote(
      jobId,
      {
        items: [
          { kind: "LABOUR", description: "Visit and labour", qty: 1, unitPrice: labour * 100 },
          { kind: "PART", description: partName, qty: 1, unitPrice: part * 100 },
        ],
        discount: 0,
        taxPercent: 18,
        note: "",
      },
      "Ravi Kumar",
    );
  const approve = async (jobId: string) => {
    const job = await db.job.findUniqueOrThrow({ where: { id: jobId }, include: { quotes: true } });
    await flow.decideQuote(job.trackToken, job.quotes.find((q) => q.status === "SENT")!.id, true);
    return job;
  };

  let i = 0;
  for (const [category, brand, title, description, area, tech, labour, part, daysAgo, partName] of done) {
    const job = await request(category, brand, title, description, area, i % 3 === 0 ? neha.id : undefined, i);
    await quote(job.id, labour, part, partName);
    await approve(job.id);
    await flow.assignTechnician(job.id, tech.id, "Ravi Kumar");
    await flow.setEnRoute(job.id, tech.id);
    await flow.startWork(job.id, tech.id, job.startCode);
    await flow.completeWork(job.id, tech.id, {
      code: job.finishCode,
      workPerformed: `Diagnosed the fault, replaced the ${partName.toLowerCase()} and tested it with the customer.`,
      technicianNotes: "Working normally at the time of leaving.",
      warrantyDays: 90,
      parts: [{ name: partName, qty: 1, serialNo: `SN-${4100 + i}` }],
    });
    if (i !== 6) await flow.markPaid(job.id, i % 2 ? "CASH" : "UPI", "Ravi Kumar");
    await flow.submitFeedback(job.trackToken, ratings[i], ratings[i] >= 4 ? "Quick and neat work." : "Came a bit late.");

    // Spread the history over past months for the charts.
    const created = new Date(Date.now() - daysAgo * 86_400_000);
    const completed = new Date(created.getTime() + 26 * 3_600_000);
    await db.job.update({
      where: { id: job.id },
      data: {
        createdAt: created,
        startedAt: new Date(completed.getTime() - 3_600_000),
        completedAt: completed,
        warrantyUntil: new Date(completed.getTime() + 90 * 86_400_000),
      },
    });
    await db.invoice.update({ where: { jobId: job.id }, data: { createdAt: completed } });
    await db.invoice.updateMany({ where: { jobId: job.id, status: "PAID" }, data: { paidAt: completed } });
    await db.jobEvent.updateMany({ where: { jobId: job.id }, data: { createdAt: completed } });
    i++;
  }

  // Open jobs at different stages.
  await request("AC", "Samsung", "AC making rattling sound", "Outdoor unit rattles loudly.", "Salt Lake", undefined, 1);
  const quoted = await request("Laptop", "Lenovo", "Keyboard keys not working", "Several keys stopped working.", "Park Street", neha.id);
  await quote(quoted.id, 400, 1500, "Keyboard");
  const approved = await request("Electrical", "", "New fan installation", "Two ceiling fans to install.", "New Town", undefined, 2);
  await quote(approved.id, 600, 100, "Fan hook");
  await approve(approved.id);
  const assigned = await request("Appliance", "Whirlpool", "Fridge not freezing", "Freezer section is not freezing.", "Salt Lake", undefined, 3);
  await quote(assigned.id, 650, 1200, "Thermostat");
  await approve(assigned.id);
  await flow.assignTechnician(assigned.id, amit.id, "Ravi Kumar");

  console.log("Demo data created.");
}

await main().finally(() => db.$disconnect());
