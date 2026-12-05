import { factories } from '@strapi/strapi';
import { validateBooking } from '../../../services/booking-validator';
import {
  MAX_ACTIVE_RESERVATIONS,
  isExemptFromReservationLimit,
} from '../../../utils/booking-limits';

// Requester of each booking for the people who manage its place: first and last name only. Strapi strips a populated
// user relation when the role may not list users; opening that listing would expose the whole directory.
async function withRequesters(strapi: any, ctx: any, body: any) {
  const viewer = ctx.state?.user?.id;
  const rows = Array.isArray(body?.data) ? body.data : body?.data ? [body.data] : [];
  const ids = rows.map((row: any) => Number(row?.id)).filter(Number.isInteger);
  if (!viewer || !ids.length) return body;
  const db = strapi.db.connection;
  const admin = (await db('up_users').select('is_app_admin').where({ id: viewer }).first())?.is_app_admin === true;
  const { rows: found } = await db.raw(`SELECT r.id, coalesce(u.id, o.id) AS user_id, coalesce(u.first_name, o.first_name) AS first_name, coalesce(u.last_name, o.last_name) AS last_name,
      EXISTS (SELECT 1 FROM infrastructures_managers_lnk m WHERE m.infrastructure_id = i.infrastructure_id AND m.user_id = ?) AS manages
    FROM reservations r
    LEFT JOIN reservations_infrastructure_lnk i ON i.reservation_id = r.id
    LEFT JOIN reservations_user_lnk ul ON ul.reservation_id = r.id LEFT JOIN up_users u ON u.id = ul.user_id
    LEFT JOIN mbc_sites.booking_owner bo ON bo.document_id = r.document_id
    LEFT JOIN up_users o ON 'strapi:' || o.document_id = bo.subject
    WHERE r.id IN (${ids.map(() => '?').join(',')})`, [viewer, ...ids]);
  for (const row of rows) {
    const f = found.find((x: any) => Number(x.id) === Number(row.id));
    if (!f || !f.user_id || (!admin && !f.manages && Number(f.user_id) !== Number(viewer))) continue;
    if (!row.user || typeof row.user !== 'object') row.user = { id: Number(f.user_id), firstName: f.first_name || '', lastName: f.last_name || '' };
  }
  return body;
}

export default factories.createCoreController('api::reservation.reservation' as any, ({ strapi }: any) => ({

  async find(ctx: any) {
    // @ts-ignore super is the core controller
    return withRequesters(strapi, ctx, await super.find(ctx));
  },

  
  async checkAvailability(ctx: any) {
    const { infrastructureId, startTime, endTime } = ctx.query;

    if (!infrastructureId || !startTime || !endTime) {
      return ctx.badRequest('Paramètres manquants: infrastructureId, startTime, endTime');
    }

    const start = new Date(startTime);
    const end = new Date(endTime);

    const conflicts = await strapi.db.query('api::reservation.reservation').findMany({
      where: {
        infrastructure: infrastructureId,
        etatReservation: { $ne: 'cancelled' },
        $or: [
          {
            startTime: { $lte: start },
            endTime: { $gt: start }
          },
          {
            startTime: { $lt: end },
            endTime: { $gte: end }
          },
          {
            startTime: { $gte: start },
            endTime: { $lte: end }
          }
        ]
      },
      populate: ['user']
    });

    return {
      available: conflicts.length === 0,
      conflicts: conflicts.map((r: any) => ({
        id: r.id,
        startTime: r.startTime,
        endTime: r.endTime,
        user: r.user?.username
      }))
    };
  },

  async create(ctx: any) {
    const user = ctx.state.user;
    if (!user) {
      return ctx.unauthorized('Vous devez être connecté');
    }

    const { infrastructure, startTime, endTime, notes } = ctx.request.body.data;

    const start = new Date(startTime), end = new Date(endTime);
    if (!Number.isFinite(+start) || !Number.isFinite(+end) || start >= end || start <= new Date()) {
      return ctx.badRequest('Choisissez un créneau à venir avec une heure de fin après le début.');
    }

    return strapi.db.transaction(async ({ trx }) => {
      const inventory = strapi.db.metadata.get('api::infrastructure.infrastructure').tableName;
      const accounts = strapi.db.metadata.get('plugin::users-permissions.user').tableName;
      const locked = await trx(inventory).select('id').where({ id: infrastructure }).forUpdate().first();
      if (!locked) return ctx.badRequest('Infrastructure introuvable');
      const account = await trx(accounts).select('document_id').where({id:user.id}).first();
      if (!account) return ctx.unauthorized('Compte indisponible');
      // Both mobile generations use the same lock order: room, then requester.
      if (strapi.db.connection.client.config.client === 'postgres' || strapi.db.connection.client.config.client === 'pg') {
        await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))',['strapi:' + account.document_id]);
      } else {
        await trx(accounts).select('id').where({id:user.id}).forUpdate().first();
      }
      const infra = await strapi.db.query('api::infrastructure.infrastructure').findOne({
        where: { id: infrastructure }, populate: ['bookingRules']
      });
      if (infra.bookingRules) {
        const validation = await validateBooking(infra,start,end,user.id);
        if (!validation.valid) return ctx.badRequest(validation.errors.map((e: any) => e.message).join(', '));
      }
      const active = { $in: ['pending','confirmed'] };
      const reservations = strapi.db.query('api::reservation.reservation');
      const conflict = await reservations.findOne({where:{
        infrastructure, etatReservation:active, startTime:{$lt:end.toISOString()}, endTime:{$gt:start.toISOString()}
      }});
      if (conflict) return ctx.badRequest('Ce créneau est déjà réservé');
      if (!await isExemptFromReservationLimit(user.id)) {
        const count = await reservations.count({where:{
          user:user.id, etatReservation:active, endTime:{$gt:new Date().toISOString()}
        }});
        if (count >= MAX_ACTIVE_RESERVATIONS) {
          return ctx.badRequest(`Vous avez déjà ${MAX_ACTIVE_RESERVATIONS} réservations en cours ou à venir. Une place se libère dès la fin d’un créneau.`);
        }
      }
      ctx.request.body.data.user = user.id;
      ctx.request.body.data.etatReservation = 'pending';
      return super.create(ctx);
    });

  },

  /**
   * Approuver une réservation (Manager only)
   */
  async approve(ctx: any) {
    const user = ctx.state.user;
    if (!user) {
      return ctx.unauthorized('Vous devez être connecté');
    }

    const { id } = ctx.params;

    // Récupérer la réservation
    const reservation = await strapi.db.query('api::reservation.reservation').findOne({
      where: { id },
      populate: ['infrastructure', 'user']
    });

    if (!reservation) {
      return ctx.notFound('Réservation introuvable');
    }

    if (reservation.etatReservation !== 'pending') {
      return ctx.badRequest('Cette réservation ne peut plus être approuvée');
    }

    // Vérifier que l'utilisateur est manager (déjà fait par policy)

    // Mettre à jour le statut
    await strapi.db.query('api::reservation.reservation').update({
      where: { id },
      data: { etatReservation: 'confirmed' }
    });

    // NOTE: La notification est envoyée automatiquement par le lifecycle hook afterUpdate
    // qui utilise createNotification() pour créer l'entrée en DB et envoyer via Firebase

    return ctx.send({ data: { id, etatReservation: 'confirmed' } });
  },

  /**
   * Rejeter une réservation (Manager only)
   */
  async reject(ctx: any) {
    const user = ctx.state.user;
    if (!user) {
      return ctx.unauthorized('Vous devez être connecté');
    }

    const { id } = ctx.params;
    const { rejection_reason } = ctx.request.body;

    if (!rejection_reason) {
      return ctx.badRequest('Raison du rejet requise');
    }

    // Récupérer la réservation
    const reservation = await strapi.db.query('api::reservation.reservation').findOne({
      where: { id },
      populate: ['infrastructure', 'user']
    });

    if (!reservation) {
      return ctx.notFound('Réservation introuvable');
    }

    if (reservation.etatReservation !== 'pending') {
      return ctx.badRequest('Cette réservation ne peut plus être rejetée');
    }

    // Mettre à jour le statut et la raison du rejet
    // NOTE: La notification est envoyée automatiquement par le lifecycle hook afterUpdate
    await strapi.db.query('api::reservation.reservation').update({
      where: { id },
      data: {
        etatReservation: 'rejected',
        rejection_reason
      }
    });

    return ctx.send({ data: { success: true, message: 'Réservation rejetée' } });
  },

  /**
   * Annuler une réservation (Requester ou Manager)
   */
  async cancel(ctx: any) {
    const user = ctx.state.user;
    if (!user) {
      return ctx.unauthorized('Vous devez être connecté');
    }

    const { id } = ctx.params;

    // Récupérer la réservation
    const reservation = await strapi.db.query('api::reservation.reservation').findOne({
      where: { id },
      populate: ['infrastructure', 'user']
    });

    if (!reservation) {
      return ctx.notFound('Réservation introuvable');
    }

    if (reservation.etatReservation === 'cancelled') {
      return ctx.badRequest('Cette réservation est déjà annulée');
    }

    // Vérifier droits (déjà fait par policy is-requester-or-manager)

    // Mettre à jour le statut
    // NOTE: La notification est envoyée automatiquement par le lifecycle hook afterUpdate
    await strapi.db.query('api::reservation.reservation').update({
      where: { id },
      data: { etatReservation: 'cancelled' }
    });

    return ctx.send({ data: { success: true, message: 'Réservation annulée' } });
  },

  /**
   * Récupérer les réservations de demain (pour n8n)
   */
  async findTomorrow(ctx: any) {
    try {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(0, 0, 0, 0);

      const dayAfterTomorrow = new Date(tomorrow);
      dayAfterTomorrow.setDate(dayAfterTomorrow.getDate() + 1);

      // Trouver les réservations confirmées pour demain
      const tomorrowReservations = await strapi.db.query('api::reservation.reservation').findMany({
        where: {
          etatReservation: 'confirmed',
          startTime: {
            $gte: tomorrow.toISOString(),
            $lt: dayAfterTomorrow.toISOString()
          }
        },
        populate: {
          user: {
            select: ['id', 'firstName', 'fcmToken']
          },
          infrastructure: {
            select: ['id', 'name']
          }
        }
      });

      ctx.body = tomorrowReservations;
    } catch (err) {
      console.error('❌ Erreur findTomorrow:', err);
      ctx.throw(500, err);
    }
  },

  async delete(ctx: any) {
    const user = ctx.state.user;
    if (!user) {
      return ctx.unauthorized('Vous devez être connecté');
    }

    const { id } = ctx.params;
    console.log(`🗑️ Tentative de suppression réservation ID: ${id} par user ID: ${user.id}`);

    // Récupérer la réservation pour vérifier qu'elle appartient à l'utilisateur
    const reservation = await strapi.db.query('api::reservation.reservation').findOne({
      where: { id },
      populate: ['user']
    });

    if (!reservation) {
      console.log(`❌ Réservation ${id} introuvable`);
      return ctx.notFound('Réservation introuvable');
    }

    console.log(`📋 Réservation trouvée - Owner: ${reservation.user?.id}`);

    // Vérifier que l'utilisateur est bien le propriétaire de la réservation
    if (reservation.user?.id !== user.id) {
      console.log(`❌ User ${user.id} n'est pas le propriétaire de la réservation ${id}`);
      return ctx.forbidden('Vous ne pouvez pas supprimer cette réservation');
    }

    // Supprimer la réservation directement via la query
    console.log(`✅ Suppression de la réservation ${id}`);
    await strapi.db.query('api::reservation.reservation').delete({
      where: { id }
    });
    console.log(`✅ Réservation ${id} supprimée avec succès`);

    return ctx.send({ data: null }, 200);
  }
}));
