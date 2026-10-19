const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { EventEmitter } = require('node:events');
const User = require('../src/models/User');
const Barber = require('../src/models/Barber');
const Service = require('../src/models/Service');
const Appointment = require('../src/models/Appointment');
const { hydrateBarberServices } = require('../src/utils/barberServices');
const { requestPerformance, monitorMongo } = require('../src/middleware/performance');
const appointments = require('../src/routes/appointments');
const { buildZonedDayRange } = require('../src/utils/timeZone');
const ids = { user:'507f1f77bcf86cd799439011', barber:'507f1f77bcf86cd799439012', service:'507f1f77bcf86cd799439013' };

async function serve(t, router, user) {
  const app = express();
  app.use(requestPerformance);
  app.use('/api/appointments', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => {server.close(resolve);server.closeAllConnections();}));
  const token = jwt.sign(user, 'performance-test-secret');
  return async (query, authenticated = true) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/appointments${query}`, {
      headers: authenticated ? { Authorization: `Bearer ${token}` } : {},
    });
    return {status:res.status, body:await res.json(), timing:res.headers.get('Server-Timing')};
  };
}

test('bounded appointment queries preserve authorization, projection, ordering, and timezone', async t => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'performance-test-secret';
  t.after(() => { if(previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  t.mock.method(User, 'findById', () => ({lean: async () => ({_id:ids.user, isMainAdmin:true})}));
  let filter, projection, sort;
  t.mock.method(Appointment, 'find', q => {filter=q; return {
    select(p){projection=p;return this;}, sort(s){sort=s;return this;},
    populate(){return this;}, lean:async()=>[],
  };});
  const get = await serve(t, appointments, {_id:ids.user, role:'admin'});
  const result = await get('?from=2026-10-24&to=2026-10-25');
  assert.equal(result.status,200);
  assert.deepEqual(filter.startAt, {$gte:buildZonedDayRange('2026-10-24').dayStart, $lte:buildZonedDayRange('2026-10-25').dayEnd});
  assert.deepEqual(sort,{startAt:1});
  assert.ok(projection.includes('customerName'));
  assert.ok(!projection.includes('createdByUserId'));
  assert.match(result.timing,/app;dur=/);
  for (const query of ['?from=2026-02-30&to=2026-03-01','?from=2026-01-01','?from=2026-01-01&to=2026-12-31','?from=2026-10-25&to=2026-10-24']) {
    assert.equal((await get(query)).status,400);
  }
  // A regular user's request remains scoped even when they supply another barber.
  const customerGet=await serve(t,appointments,{_id:ids.user,role:'user'});
  await customerGet(`?from=2026-10-24&to=2026-10-24&barberId=${ids.barber}`);
  assert.equal(filter.createdByUserId,ids.user);
  // A barber admin's own barber overrides any requested barber.
  t.mock.method(User, 'findById', () => ({lean:async()=>({_id:ids.user,isMainAdmin:false,barberId:ids.barber})}));
  t.mock.method(Barber,'findById',()=>({select(){return this;},lean:async()=>({_id:ids.barber,name:'another barber'})}));
  const barberGet=await serve(t,appointments,{_id:ids.user,role:'admin',barberId:ids.barber});
  await barberGet('?from=2026-10-24&to=2026-10-24&barberId=507f1f77bcf86cd799439099');
  assert.equal(String(filter.barberId),ids.barber);
  assert.equal((await get("", false)).status,401);
});

test('shared service catalog eliminates per-barber service queries with identical output', async t => {
  const service={_id:ids.service,name:'Haircut',price:50,durationMin:30};
  let reads=0;
  t.mock.method(Service,'find',()=>{reads++;return {lean:async()=>[service]};});
  const assignments=[{serviceId:ids.service,price:60,durationMin:25}];
  const before=await Promise.all(Array.from({length:5},()=>hydrateBarberServices(assignments)));
  assert.equal(reads,5);
  reads=0;
  const catalog=await Service.find({}).lean();
  const map=new Map(catalog.map(s=>[String(s._id),s]));
  const after=await Promise.all(Array.from({length:5},()=>hydrateBarberServices(assignments,map)));
  assert.equal(reads,1);
  assert.deepEqual(after,before);
  console.info('CONTROLLED QUERY COUNT: five barbers, catalog reads 5 -> 1 (stubbed database; no latency claim)');
});

test('performance monitoring counts parallel database commands and emits no request contents', async t => {
  const client=new EventEmitter(); monitorMongo(client); monitorMongo(client);
  const req={path:'/api/appointments/private-id',method:'GET',route:{path:'/:id'}};
  const res=new EventEmitter(); res.statusCode=200;res.writableFinished=true;
  const headers={};res.setHeader=(k,v)=>{headers[k]=v;};res.writeHead=()=>{};
  const logs=[];t.mock.method(console,'info',value=>logs.push(JSON.parse(value)));
  const prior=process.env.PERF_LOG_ALL; process.env.PERF_LOG_ALL='true';
  t.after(()=>{if(prior===undefined)delete process.env.PERF_LOG_ALL;else process.env.PERF_LOG_ALL=prior;});
  requestPerformance(req,res,()=>{
    client.emit('commandStarted',{requestId:1,commandName:'find',command:{find:'customers',filter:{secret:'never log this'}}});
    client.emit('connectionCheckedOut',{durationMS:7,address:'private-host'});
    client.emit('commandStarted',{requestId:2});
    client.emit('commandSucceeded',{requestId:1});
    client.emit('commandFailed',{requestId:2,failure:new Error('private detail')});
    res.writeHead(200);res.emit('finish');res.emit('close');
  });
  assert.equal(logs.length,1);assert.equal(logs[0].dbOperations,2);assert.equal(logs[0].dbErrors,1);
  assert.equal(logs[0].route,'/api/appointments:/:id');
  assert.equal(logs[0].poolWaitMs,7);assert.equal(logs[0].dbBreakdown['customers:find'].count,1);
  assert.match(headers['Server-Timing'],/mongo_customers_find;dur=/);
  assert.ok(!JSON.stringify(logs).includes('private'));assert.match(headers['Server-Timing'],/dbops;desc="2"/);
});

test('/me reuses its authoritative user read and returns no password', async t => {
  const authRoutes=require('../src/routes/auth.routes');
  const handler=authRoutes.stack.find(layer=>layer.route?.path==='/me').route.stack.at(-1).handle;
  const prior=process.env.JWT_SECRET;process.env.JWT_SECRET='performance-test-secret';
  t.after(()=>{if(prior===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=prior;});
  let userReads=0,barberReads=0;
  t.mock.method(User,'findById',()=>{userReads++;return {lean:async()=>({_id:ids.user,role:'admin',barberId:ids.barber,isMainAdmin:true,password:'never-return'})};});
  t.mock.method(Barber,'findById',()=>{barberReads++;return {select(){return this;},lean:async()=>({_id:ids.barber})};});
  const token=jwt.sign({_id:ids.user},'performance-test-secret');
  let result;
  await handler({headers:{authorization:`Bearer ${token}`}},{json:value=>{result=value;}});
  assert.equal(userReads,1);assert.equal(barberReads,1);
  assert.equal(result.user.isMainAdmin,true);assert.equal(result.user.password,undefined);
});

test('public barber catalog uses one aggregation and no linked user reads; admin list still requires auth', async t => {
  const router=require('../src/routes/barber.routes');
  const handler=router.stack.find(layer=>layer.route?.path==='/'&&layer.route.methods.get).route.stack.at(-1).handle;
  let pipeline;
  t.mock.method(Barber,'aggregate',async stages=>{pipeline=stages;return [{_id:ids.barber,name:'Barber',barberServices:[{serviceId:ids.service,price:60,durationMin:30}],serviceCatalog:[{_id:ids.service,name:'Haircut',price:50,durationMin:25}]}];});
  t.mock.method(User,'find',()=>{throw new Error('public path must not query accounts');});
  t.mock.method(Service,'find',()=>{throw new Error('catalog already joined');});
  let result,status=200;
  const res={headersSent:false,json:value=>{result=value;res.headersSent=true;},status:code=>{status=code;return res;}};
  await handler({query:{activeOnly:'true'}},res);
  assert.equal(result[0].barberServices[0].service.name,'Haircut');
  assert.equal(result[0].linkedUser,undefined);assert.equal(result[0].serviceCatalog,undefined);
  assert.deepEqual(pipeline[0],{$match:{isActive:true}});
  assert.equal(pipeline[2].$lookup.foreignField,'_id');
  await handler({query:{all:'true'},headers:{}},res);
  assert.equal(status,401);
});

test('actual barber locks serialize same-barber conflicts while allowing other barbers concurrently', async t => {
  const Lock=require('../src/models/BarberBookingLock');
  const locks=new Map(),bookings=[];
  t.mock.method(Lock,'create',async doc=>{
    if(locks.has(doc.barberId)){const error=new Error('duplicate');error.code=11000;throw error;}
    locks.set(doc.barberId,doc);return doc;
  });
  t.mock.method(Lock,'deleteOne',async filter=>{
    const lock=locks.get(String(filter.barberId));
    if(lock && (filter.ownerToken===lock.ownerToken || filter.expiresAt?.$lte>=lock.expiresAt))locks.delete(String(filter.barberId));
    return {deletedCount:1};
  });
  t.mock.method(Appointment,'findOne',filter=>({lean:async()=>bookings.find(b=>String(b.barberId)===String(filter.barberId)&&b.startAt<filter.startAt.$lt&&b.endAt>filter.endAt.$gt)||null}));
  const {withBarberLocks,findOverlap}=appointments._private;
  const startAt=new Date('2030-10-19T10:00:00Z'),endAt=new Date('2030-10-19T10:30:00Z');
  async function book(barberId){return withBarberLocks([barberId],async()=>{
    if(await findOverlap({barberId,startAt,endAt})){const e=new Error('Conflict');e.status=409;throw e;}
    await new Promise(resolve=>setTimeout(resolve,10));bookings.push({barberId,startAt,endAt});return 'booked';
  });}
  const same=await Promise.allSettled([book(ids.barber),book(ids.barber)]);
  assert.equal(same.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(same.find(r=>r.status==='rejected').reason.status,409);
  assert.equal(locks.size,0);
  const distinct=await Promise.allSettled([book('507f1f77bcf86cd799439021'),book('507f1f77bcf86cd799439022')]);
  assert.ok(distinct.every(r=>r.status==='fulfilled'));
  await Promise.all([
    withBarberLocks([ids.barber,'507f1f77bcf86cd799439021'],async()=>{}),
    withBarberLocks(['507f1f77bcf86cd799439021',ids.barber],async()=>{}),
  ]);
  assert.equal(locks.size,0);
});

test('parallel public booking preparation still rejects a blocked customer before acquiring locks or inserting', async t => {
  const Customer=require('../src/models/Customer'), Lock=require('../src/models/BarberBookingLock');
  const handler=appointments.stack.find(l=>l.route?.path==='/'&&l.route.methods.post).route.stack.at(-1).handle;
  let serviceStarted=false, customerStarted=false;
  let releaseService;
  const ready=new Promise(resolve=>{releaseService=resolve;});
  t.mock.method(Barber,'findById',()=>{serviceStarted=true;return {lean:async()=>{await ready;return {_id:ids.barber,barberServices:[]};}};});
  t.mock.method(Service,'findById',()=>({lean:async()=>({_id:ids.service,name:'Haircut',durationMin:30,price:50})}));
  t.mock.method(Customer,'findOne',()=>({select(){return this;},lean:async()=>{customerStarted=true;assert.equal(serviceStarted,true);releaseService();return {isBlocked:true};}}));
  t.mock.method(Lock,'create',()=>{throw new Error('blocked customer reached booking lock');});
  t.mock.method(Appointment,'create',()=>{throw new Error('blocked customer reached insert');});
  t.mock.method(console,'error',()=>{});
  let status=200;const res={status:code=>{status=code;return res;},json:()=>{}};
  await handler({body:{barberId:ids.barber,startAt:'2030-10-19T10:00:00Z',serviceId:ids.service,customerName:'Fixture',phone:'0500000000'}},res);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(customerStarted,true);assert.equal(status,403);
});

test('customer count endpoint returns only a count and preserves authentication and admin authorization', async t => {
  const Customer=require('../src/models/Customer');
  const routes=require('../src/routes/customers.routes');
  t.mock.method(Customer,'countDocuments',()=>({hint:async index=>{assert.equal(index,'_id_');return 1234;}}));
  const prior=process.env.JWT_SECRET;process.env.JWT_SECRET='performance-test-secret';
  t.after(()=>{if(prior===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=prior;});
  const admin=await serve(t,routes,{_id:ids.user,role:'admin'});
  assert.deepEqual((await admin('/count')).body,{count:1234});
  assert.equal((await admin('/count',false)).status,401);
  const user=await serve(t,routes,{_id:ids.user,role:'user'});
  assert.equal((await user('/count')).status,403);
});
