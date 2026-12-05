# Pilote multi-sites de Ma Base Connectée

Le pilote permet aux agents de visiter les bases ouvertes, consulter huit rubriques, réserver un lieu, demander du matériel et signaler une fiche. Le portail gère les demandes, le mess, les publications et les droits locaux. Les deux clients mobiles utilisent la même API. Son API et son portail sont montés par Strapi sous `/multisite/` lorsque `MBC_SITES_ENABLED=true`. Les tables du pilote résident dans le schéma PostgreSQL `mbc_sites`. Son installation est explicite. Le démarrage de Strapi ne lance aucune migration du pilote.

## Instance Clever Cloud de recette

Dans l’organisation BASE AERIENNE 126, l’application Docker `mbc-multisite-preprod` est hébergée à Paris avec son add-on PostgreSQL DEV `mbc-multisite-preprod-db`. Le budget initial de 16 € pour 30 jours correspondait à une seule XS. La recette est passée à une plage S–M, de 1 à 4 instances. Vérifier la consommation dans Clever Cloud et arrêter l’application depuis sa vue d’ensemble à la fin de la recette. Le script de déploiement ne programme pas cet arrêt.

Depuis la racine du backend, `python3 multisite/preprod/deploy.py prepare /tmp/mbc-contexte-a-verifier` produit le contexte Docker dans un **nouveau** dossier. `python3 multisite/preprod/deploy.py deploy` envoie le même ensemble de sources au dépôt Git de cette seule application. Il faut une clé SSH autorisée par Clever. La préparation utilise Node 20 et npm sur le poste de déploiement. Elle installe les dépendances verrouillées dans un dossier temporaire et vérifie les types en compilant Strapi. Le contexte remis à Clever contient le résultat compilé, le pilote, les manifestes de dépendances et le script de démarrage. L’instance Docker installe ses dépendances Linux de production dans l’image finale et démarre Strapi depuis le JavaScript compilé. Les sauvegardes, uploads et fichiers de configuration locaux sont exclus. Après le succès du build dans Activity, `python3 multisite/preprod/deploy.py verify` vérifie sur l’origine de recette la santé de Strapi (HTTP 200), le portail multisite (HTTP 200) et la réponse à une lecture des affectations sans session (HTTP 401).

Le démarrage vérifie l’identifiant Clever et initialise le schéma sur le PostgreSQL lié. Les clés Strapi sont propres à la recette. Les agents de test se connectent sur `POST /api/auth/local`. Le serveur expose également le contrôle de santé et le pilote. Le formulaire public d’inscription est fermé. Le portail de gestion exige un client OIDC avec authentification forte.

### Tester le choix de base sur les deux applications

Dans les variables protégées de la seule application Clever de recette, `MBC_PREPROD_ACCOUNTS` accepte un tableau JSON. Chaque objet contient un `username` commençant par `test-`, un `password` aléatoire individuel de 20 à 72 octets ASCII et une liste `sites`. Pour préparer trois profils, cette commande macOS copie le JSON dans le presse-papiers. Conserver les identifiants dans le gestionnaire de mots de passe de recette avant de vider le presse-papiers.

```sh
python3 - <<'PYTHON' | pbcopy
import json, secrets
profiles = {"test-nouveau": [], "test-membre": ["recette-a"], "test-mobile": ["recette-a", "recette-b"]}
print(json.dumps([dict(username=name, password=secrets.token_urlsafe(32), sites=sites)
                  for name, sites in profiles.items()]))
PYTHON
```

Au démarrage, Strapi crée les deux bases fictives et les nouveaux comptes avec un simple rôle de membre. À la première connexion, un compte sans affectation choisit A ou B. Un agent affecté uniquement à A arrive sur A et peut immédiatement consulter B. La dernière base choisie est mémorisée pour cette session. « Mes affectations » permet de demander un rattachement. Le serveur hache les mots de passe. Une fois les comptes créés, la variable peut être retirée. Les redémarrages préservent les décisions prises depuis la création, y compris les révocations.

Pour renouveler les mots de passe des trois profils ci-dessus et le sel des jetons de transfert de recette, utiliser `python3 multisite/preprod/deploy.py deploy --renew-test-secrets` avec le CLI Clever connecté. Au démarrage, le serveur synchronise les mots de passe des comptes de test existants et conserve leurs affectations et blocages. La commande `python3 multisite/preprod/deploy.py verify-account test-mobile` demande le mot de passe en saisie masquée, ouvre une session sur le backend de recette et affiche les rattachements et les bases ouvertes à la consultation.

Les deux projets Expo ont un profil de distribution interne `recette` qui sélectionne cette connexion et l’origine `https://app-cab76311-7860-480f-b5dd-d825f638108a.cleverapps.io`. Le nom affiché est « Ma Base Recette », avec les identifiants natifs `app.mabase.recette` sur iOS et `com.mabase.app.recette` sur le fork Android. Pour distribuer un build de recette signé, utiliser `eas build --profile recette --platform ios` dans le projet iOS ou `eas build --profile recette --platform android` dans le fork Android. La distribution interne iOS nécessite un profil de signature pour cet identifiant et les appareils concernés.

Pour compiler localement, partir d’une copie dédiée de chaque frontend. Depuis le dossier commun MBC, les commandes suivantes préparent deux dossiers neufs, avec le profil de recette et les versions de dépendances de chaque fork. Les projets Xcode et Gradle seront générés dans ces dossiers.

```sh
python3 mbc-backend/multisite/preprod/mobile.py ios /tmp/mbc-mobile-ios
python3 mbc-backend/multisite/preprod/mobile.py android /tmp/mbc-mobile-android
```

Dans le dossier iOS, exécuter `npm ci` puis `npx expo run:ios --configuration Release` pour démarrer sur simulateur. Dans le dossier Android, exécuter `npm ci`, puis `npx expo prebuild --platform android --no-install` et `(cd android && ./gradlew :app:assembleRelease)`. L’APK de test se trouve sous `android/app/build/outputs/apk/release/`. Ces commandes emploient le Node du terminal et les SDK locaux. Pour distribuer sur des iPhone physiques, utiliser le profil interne signé décrit plus haut.

### Connexion habituelle et gestion nominative

Pour un build pilote sur le backend qui délivre déjà les sessions mobiles ProConnect, sélectionner `EXPO_PUBLIC_MBC_SITES_AUTH=strapi` et fixer `EXPO_PUBLIC_MBC_SITES_ORIGIN` à l’origine exacte de l’API historique. Activer `MBC_SITES_ENABLED` et `MBC_SITES_STRAPI_MOBILE` sur ce backend après installation du schéma. Le code mobile vérifie cette origine avant de charger la session. Le backend valide le JWT avec sa propre clé et lit le compte actif à chaque requête. Les affectations sont liées à l’identifiant de document stable du compte Strapi. Les jetons locaux de recette expirent après huit heures.

La gestion utilise une identité OIDC nominative distincte. Le futur responsable se connecte au portail et y dépose sa demande. Pour gérer une base, l’administrateur central vérifie puis nomme le responsable. Pour publier et relire, le responsable local accepte la candidature éditoriale dans **Équipe**. Le serveur ne rapproche pas les identités par adresse mail. Pour éprouver la gestion avec un vrai fournisseur, configurer ensemble `MBC_SITES_ISSUER`, `MBC_SITES_CLIENT_ID` et `MBC_SITES_CLIENT_SECRET`, déclarer le retour HTTPS `/multisite/auth/callback` de cet environnement, puis renseigner `MBC_SITES_CENTRAL_SUBJECTS`. Le test des anciens binaires requiert une copie isolée du backend historique accessible depuis les appareils.

## Consultation pendant une mission

Toute session mobile authentifiée peut lire les publications des bases actives. Les huit rubriques couvrent covoiturage, infrastructures, petites annonces, matériel, agenda, informations de la base, contacts utiles et alertes générales. Les menus et les annonces validées apparaissent sur l’accueil de la base. Le changement de base ne modifie aucune affectation ni aucun abonnement aux notifications.

### Petites annonces et covoiturage pendant une mission

Le serveur vérifie l’affectation au moment de l’envoi. Une proposition de visiteur reste dans son suivi personnel et dans **Publications des visiteurs** sur le portail de la base destinataire. Elle entre dans la collection Strapi et dans le catalogue lors de l’accord du responsable local. Le responsable peut la refuser en expliquant sa décision. L’auteur peut retirer sa proposition en attente ou sa publication. Un agent affecté publie directement dans sa base. Un envoi rejoué après une coupure retrouve la même proposition.

### Rattacher une fiche depuis le portail

Dans **Administration des bases**, une personne habilitée au niveau central sélectionne la base destinataire et la rubrique. Elle recherche une fiche publiée par titre ou par identifiant de document Strapi, relit le résumé puis propose son rattachement. La recherche porte sur les fiches disponibles dans la rubrique choisie. Les documents déjà attribués ou en attente sont exclus.

Dans **Catalogue**, un responsable de la base destinataire, connecté avec une identité forte distincte, accepte ou refuse la proposition. Une fiche modifiée depuis la proposition doit être refusée puis proposée à nouveau. L’acceptation, le rattachement et l’entrée d’historique sont enregistrés dans la même transaction. Le catalogue du portail permet de vérifier ce que voient les lecteurs mobiles dans chacune des huit rubriques. Le rattachement désigne la base propriétaire du document Strapi. Les modifications ultérieures de la fiche suivent son circuit de publication Strapi existant.

Pour installer cette évolution sur un environnement pilote déjà initialisé, réexécuter `node multisite/provision.cjs init` sur sa base de données. Le script conserve les rattachements existants. Le démarrage dédié à Clever Cloud de préproduction effectue déjà cette étape.

Pour une reprise opérateur en ligne de commande, vérifier la base propriétaire puis exécuter `node multisite/provision.cjs attach-content <code-base> <rubrique> <documentId>`. Les identifiants des rubriques sont `carpools`, `infrastructures`, `marketplace`, `equipment`, `events`, `bulletins`, `contacts` et `alerts`. Un document sans association reste invisible dans le pilote. Une seconde association à une autre base est refusée. Cette version couvre la lecture des fiches et des images associées. Les demandes de réservation, les échanges privés et la modération ont leurs propres parcours.

### Base propriétaire et suivi des demandes

Pour les huit rubriques du catalogue, `mbc_sites.content_site` relie le type de fiche et son `documentId` Strapi à une seule base. Les menus et annonces créés dans le pilote portent directement leur base. Une réservation prend la base de son infrastructure et une demande de prêt ou de don celle de son matériel. Le demandeur peut consulter une autre base sans modifier ce rattachement.

Dans le portail, un responsable peut ouvrir **Demandes**, choisir les réservations ou le matériel et parcourir les demandes en attente de la base sélectionnée. Les réservations sortent de la liste à la fin du créneau. Les parents sans rattachement sont exclus. Le responsable accepte ou refuse depuis le portail. Pour un prêt, il enregistre également la remise et la restitution. Les signalements des petites annonces et des trajets apparaissent dans **Modération** sur la base de la fiche. Le retrait agit sur le document Strapi.

## Répétition en préproduction

1. Utiliser une instance Strapi de préproduction et une base PostgreSQL de test. Utiliser les identifiants ProConnect d’intégration pour le pilote. Le backend historique lance ses propres tâches planifiées au démarrage. Isoler également les services et identifiants Firebase, n8n et de stockage historiques de cette instance.
2. Depuis la racine du backend, installer les dépendances habituelles. Fournir `MBC_SITES_DATABASE_URL` au processus opérateur depuis le gestionnaire de secrets. Cette connexion doit cibler la même base de test que Strapi. L’utilisateur SQL de Strapi doit disposer des droits sur le schéma du pilote.
3. Initialiser le schéma et créer la première base fictive. La deuxième sera créée depuis le portail pendant la recette.

```sh
node multisite/provision.cjs init
node multisite/provision.cjs site pilote-a "Base pilote A"
```

4. Pour la répétition avec le fournisseur d’identité, configurer Strapi avec ces paramètres puis démarrer le backend de test.

| Variable | Valeur attendue |
|---|---|
| MBC_SITES_ENABLED | true pour monter le pilote |
| MBC_SITES_ORIGIN | Origine HTTPS du backend pilote, sans chemin ni slash final |
| MBC_SITES_TRUST_PROXY | true sur l’instance pilote si le proxy administré termine TLS, filtre les en-têtes transmis et constitue le seul accès à Strapi. Désactivé par défaut. |
| MBC_SITES_ISSUER | Identifiant exact de l’émetteur ProConnect du pilote, y compris son chemin API |
| MBC_SITES_CLIENT_ID et MBC_SITES_CLIENT_SECRET | Client ProConnect de préproduction |
| MBC_SITES_CENTRAL_SUBJECTS | Tableau JSON des identités OIDC nominatives vérifiées habilitées à ouvrir des sites. Vide par défaut. |
| MBC_SITES_PUSH_ENABLED | true seulement pour la répétition avec un projet Firebase de test |

Enregistrer le retour HTTPS `/multisite/auth/callback` sous l’origine du pilote auprès du fournisseur d’identité. Le navigateur doit voir une connexion HTTPS et Strapi doit la reconnaître pour poser les cookies sécurisés. Limiter la confiance accordée aux en-têtes de proxy au reverse proxy administré.

5. Construire chacun des deux projets Expo avec `EXPO_PUBLIC_MBC_SITES_ORIGIN` égal à cette origine. Cette variable sélectionne le parcours pilote à la compilation. Un build ordinaire sans cette variable utilise le parcours historique et son propre traitement Firebase. Le profil interne `recette` décrit plus haut dispose de ses propres identifiants. Pour le parcours OIDC mobile qui utilise le schéma historique `mabase`, employer un appareil de test dédié.
6. Connecter l’administrateur central au portail `/multisite/`. Dans « Administration des bases », saisir le code `pilote-b` et son nom, cliquer sur « Créer en préparation » puis « Ouvrir ». Dans le portail du futur responsable, choisir la base sous « Demander à gérer une base » et sélectionner « Gérer la base et son équipe ». Envoyer la demande. Actualiser le portail, vérifier l’identité de la personne puis utiliser « Nommer responsable » dans la carte de la base concernée. Le responsable peut désormais traiter les demandes d’affectation sur cette base avec sa propre session forte. La même procédure de nomination s’applique à la première base.

   Sur le téléphone d’un agent sans affectation, choisir A puis « Changer de base » et B. Sur chaque base, lire le menu, les annonces et les différentes rubriques. Vérifier que le nom de la base et les fiches changent ensemble. Les affectations figurent dans « Mon compte ».
7. Avant les essais avec des menus historiques, prendre une sauvegarde de la base de test et répéter sa restauration. La commande suivante lit les plats actifs de `public.daily_menus` et propose un brouillon par date. Les métadonnées nutritionnelles restent dans Strapi.

```sh
node multisite/provision.cjs import-menus pilote-a preview
node multisite/provision.cjs import-menus pilote-a apply
```

Le mode preview exécute la copie dans une transaction annulée. La reprise des brouillons est rejouable. Jusqu’à la bascule, les mises à jour des menus historiques suivent le circuit existant. Les affectations des agents doivent être vérifiées avant toute reprise nominative.

## Du Worker au brouillon

Le fichier `cloudflare/mail-receipt.mjs` fournit une fonction à intégrer au Worker existant. Après authentification du courrier et correspondance avec la liste autorisée, le Worker choisit le site, l’expéditeur normalisé et l’identifiant stable du message. Il signe ces trois valeurs avec sa clé privée Ed25519. Conserver cette clé dans les secrets du Worker. Le workflow n8n reçoit le résultat dans `receipt`.

Pour habiliter une source, placer le jeton aléatoire de dépôt dans `MBC_SITES_SOURCE_TOKEN` pour la commande opérateur, puis le conserver dans les credentials n8n. Utiliser au moins 32 octets aléatoires encodés en base64url. La base conserve son empreinte. La coordonnée publique `x` vient du JWK du Worker.

```sh
node multisite/provision.cjs source pilote-a mess@intradef.gouv.fr '<x public du Worker>'
```

Dans le workflow pilote, envoyer une requête POST vers `/multisite/mail/menus` avec `Authorization: Bearer <jeton de cette source>` et un corps JSON. Pour une semaine de menus, envoyer une proposition par date avec le même identifiant de message.

```json
{
  "sender": "mess@intradef.gouv.fr",
  "messageId": "<identifiant-stable-du-message>",
  "date": "2026-11-30",
  "meal": "Entrée, plat et dessert proposés",
  "receipt": { "timestamp": 1796000000, "signature": "<signature retournée par le Worker>" }
}
```

L’attestation est valable 15 minutes. Une reprise plus tardive repasse par la source de confiance. L’attestation couvre la provenance. Le gestionnaire vérifie le texte extrait avant publication. L’association entre jeton, clé publique et adresse fixe le site côté serveur. Une révocation utilise `node multisite/provision.cjs disable-source pilote-a mess@intradef.gouv.fr`. Les routes n8n historiques existent toujours. Employer pour ce workflow des credentials distincts et limiter son accès réseau aux routes du pilote.

### Workflow n8n de recette

Le fichier `n8n/flux-mail-reference.json` conserve les 47 nœuds et les connexions de l’export fourni. Les données épinglées, les références de credentials, l’identifiant du webhook et les cibles du backend de production ont été retirés ou remplacés. Il sert à relire le comportement historique.

Importer `n8n/menus-pilote.json` dans une instance n8n de préproduction. Le workflow est livré inactif. Configurer le secret Header Auth du webhook dédié, les credentials Gemini de test sur les deux appels et un credential Header Auth distinct pour le dépôt, avec le champ `Authorization` égal à `Bearer <jeton de la source>`. Renseigner l’URL HTTPS fixe du backend de préproduction dans le dernier nœud. Utiliser un workflow configuré par source pour ce pilote. Vérifier que le Worker envoie le secret du webhook et, dans le corps JSON, `from` (adresse autorisée normalisée), `messageId` et `receipt` en plus des champs de l’ancien export.

Le routeur utilise le corps `textPlain`. Seul un mail classé comme création de menus atteint le dépôt. Un lot mixte ou deux entrées pour le même jour interrompent le traitement avant toute écriture. Après un échec partiel de livraison HTTP, le lot peut être rejoué avec une attestation valide. Le serveur dédoublonne par source, identifiant de mail et date. La recette utilise des mails et pièces jointes fictifs pour les deux appels Gemini.

## Authentification et publication

Pour le parcours OIDC dédié, le retour vérifie la signature, l’émetteur, l’audience, le nonce, le navigateur initiateur et le délai de la demande. Sur mobile, le lien de retour contient un ticket à usage unique qui exige le secret PKCE du téléphone. Les sessions mobiles issues de cet échange expirent après huit heures. Le portail utilise un cookie HttpOnly, une vérification d’origine sur les écritures et une session de trente minutes.

Le backend lit les adresses du fournisseur dans son document de découverte OIDC et utilise S256 pour l’échange serveur lorsque le fournisseur l’annonce. La preuve du téléphone reste obligatoire pour échanger le ticket mobile. Pour le portail, vérifier que le client d’intégration reçoit un `auth_time` signé ainsi que les preuves de facteur attendues. Une session fédérée trop ancienne exige une nouvelle authentification auprès du fournisseur. [Implémentation technique ProConnect](https://partenaires.proconnect.gouv.fr/docs/fournisseur-service/implementation_technique)

Vérifier que les journaux du proxy et du fournisseur de plateforme excluent les chaînes de requête des callbacks, les cookies et les en-têtes d’autorisation.

Les opérations de gestion exigent une preuve récente de dix minutes. La configuration initiale exige une valeur ACR MFA reconnue, un `auth_time` signé et une méthode `pop` ou `hwk` déclarée par le fournisseur. Valider ces valeurs avec le fournisseur d’identité pilote. La récupération d’un facteur relève du fournisseur d’identité. Prévoir deux responsables équipés avant le test d’indisponibilité de l’un d’eux.

Une annonce proposée devient visible après accord d’un autre sujet OIDC habilité dans la même base. Le serveur verrouille la version relue. L’audience est la base entière et ne peut être changée sur la proposition. Quand l’éditeur choisit de notifier les agents, la mise en file est enregistrée dans la transaction de publication. La gestion des alertes opérationnelles requiert encore la définition du circuit d’astreinte.

Le mobile conserve au plus trois petits menus dans le stockage sécurisé pour la dernière base consultée, pendant trente minutes au maximum et dans la limite de l’expiration de la session, avec une clé liée à la session. En ligne, la suspension d’une base ou le blocage du compte coupe la consultation. Le retrait d’une affectation supprime les droits liés à ce rattachement et laisse la consultation des publications ouvertes. En mode avion, une donnée déjà enregistrée peut rester lisible jusqu’à expiration de cette fenêtre. Les annonces sont relues en ligne.

### Messagerie des référents

Chaque base gère sa liste de fonctions de référent dans l’onglet **Référents** du portail. Au premier accès, la liste contient Président des Officiers, Président des Sous-Officiers, Président des Militaires du Rang et Référent Mixité. Le responsable peut ajouter une fonction ou supprimer une fonction sans titulaire. Il affecte à chaque fonction autant de personnes que nécessaire, en choisissant un compte affecté et le nom affiché. Une fonction sans titulaire n’apparaît pas dans l’application.

Dans l’application, l’agent ouvre l’onglet **Messages**, touche **Contacter un référent** et choisit la fonction. Il choisit la personne si plusieurs titulaires assurent la fonction. Avant le premier envoi, l’écran rappelle le nom, la fonction et la base. Le serveur refuse l’envoi si la désignation a été retirée ou modifiée depuis l’affichage. La conversation s’ouvre ensuite dans l’écran de chat habituel. Pendant la découverte sans compte, des référents fictifs sont proposés.

L’échange est nominatif (`mbc_sites.conversation`). Le successeur d’un référent démarre une nouvelle conversation et ne voit pas l’historique de son prédécesseur. Après un retrait, les deux participants d’origine relisent l’historique, mais ne peuvent plus écrire. Le référent voit l’adresse de messagerie de la session de l’agent. Les identifiants de session ne sont jamais transmis au mobile. Les échanges ne figurent pas dans `mbc_sites.audit`. Un référent qui se connecte avec une autre identité que celle désignée ne voit pas ses conversations.

Chaque participant peut bloquer l’autre depuis la conversation. Le blocage s’applique au couple de personnes, toutes fonctions et bases confondues. La personne bloquée lit « Envoi impossible » sans connaître la raison. L’historique reste lisible et le déblocage est possible à tout moment.

Seul le destinataire d’un message peut le signaler, par un appui long sur le message. Le signalement transmet uniquement ce message et le motif. Il arrive dans **Modération → Messages signalés aux référents** de la base. Si un responsable de cette base participe à la conversation, il arrive dans **Administration des bases**, sous la base concernée, pour l’administration centrale.

Pour installer cette évolution sur un environnement déjà initialisé, réexécuter `node multisite/provision.cjs init`.

## Notifications du pilote

La cloche du mobile ouvre les réponses de toutes les bases actives. Une réservation, un prêt ou une publication de visiteur produit une réponse personnelle dans l’application après la décision locale, même si les notifications du téléphone sont désactivées. L’entrée indique la base, le résultat et le motif éventuel. Un appui ouvre le service concerné. Les alertes générales de la base consultée restent accessibles depuis cet écran. Une annonce explicitement diffusée apparaît aussi pour ses membres et la lecture revérifie l’affectation.

Pour tester la remise, utiliser des builds configurés avec un projet Firebase de test distinct. Activer les notifications dans la session mobile. Fournir au processus de remise `MBC_SITES_DATABASE_URL`, `MBC_SITES_PUSH_ENABLED=true`, `MBC_SITES_FIREBASE_PROJECT` et `MBC_SITES_FIREBASE_CREDENTIALS` (chemin du fichier du compte de service de test).

Exécuter `node multisite/deliver.cjs` périodiquement dans cet environnement. Une exécution traite jusqu’à 100 notifications. Pour une annonce, elle revérifie l’appareil, le compte, la session et l’affectation. Pour une réservation, elle vérifie la propriété de la demande, son état, sa base et son échéance. Pour un message, elle vérifie que le destinataire participe toujours à la conversation et que sa session mobile reste valide. Sur écran verrouillé, la notification d’un message affiche seulement « Nouveau message · fonction · base », sans le nom de l’expéditeur ni le texte. L’appui ouvre la conversation. Chaque envoi dispose de cinq tentatives au maximum. Le texte visible sur écran verrouillé est générique. Une interruption après acceptation par Firebase et avant l’écriture en base peut occasionner une nouvelle tentative. L’identifiant de regroupement est stable. Surveiller les lignes de `mbc_sites.delivery` avec `attempts=5` et sans date d’envoi. Planifier `node multisite/provision.cjs cleanup` pour retirer les sessions et défis expirés.

## Recette, audit et retour arrière

La suite `multisite/test` utilise PostgreSQL embarqué et des identités synthétiques. Depuis ce dossier, installer les dépendances de test puis exécuter `npm test`. La dépendance jose est également déclarée par le backend. Aucun appel FCM réel n’est effectué par la suite.

Pour rejouer le parcours des affectations avec les deux composants mobiles et le portail, installer les dépendances habituelles de chaque frontend. Dans un répertoire de test séparé pour chacun, installer `react` et `react-test-renderer` à la version exacte de React installée par ce frontend. Depuis le dossier commun aux trois projets, exécuter les deux commandes suivantes en renseignant le chemin de chaque répertoire de test.

```sh
node mbc-backend/multisite/test/mobile-memberships.cjs MaBaseConnecteeClean "$RENDERER_IOS"
node mbc-backend/multisite/test/mobile-memberships.cjs ANDROID-MaBaseConnecteeClean "$RENDERER_ANDROID"
```

Ajouter `recette` ou `strapi` comme dernier argument à chacune de ces commandes pour rejouer le parcours avec le formulaire de recette ou une session historique simulée. Sans argument, le test utilise la session mobile OIDC du pilote.

Ce scénario actionne les contrôles du portail dans un DOM de test et les écrans React des deux projets. Le stockage sécurisé, le réseau mobile et les identités sont simulés. La recette avec ProConnect et les téléphones physiques figure ci-dessous.

| Parcours restant à éprouver en préproduction | Observation attendue |
|---|---|
| Worker et workflow n8n réels | Une source de A dépose un brouillon sur A, un rejeu retrouve le même brouillon, le contenu reste invisible avant validation. |
| ProConnect avec le fournisseur des agents | Connexion nominative vérifiée sur les deux mobiles, confirmation forte sur le portail et refus si les preuves exigées manquent. |
| Deux téléphones, deux bases et un utilisateur multi-affecté | Menu correct, choix de base, cache hors ligne limité, demande d’accès et révocation. |
| Deux valideurs et deux appareils | Une annonce modifiée exige une nouvelle relecture. Seuls les membres autorisés de sa base reçoivent un avis générique. |
| Application déjà distribuée | Menus, authentification, réservations, alertes et notifications historiques restent utilisables après la mise en place du pilote en préproduction. |
| Cloisonnement complet avant ouverture à une autre base | Vérifier aussi les routes historiques de lecture et d’inscription, le panneau Strapi, les médias, les réservations, le matériel, le covoiturage, la modération, Firestore, les calendriers et les tâches planifiées. Les intégrations historiques de ces modules sont encore mono-site. |

Pour suspendre uniquement une base, utiliser `node multisite/provision.cjs suspend pilote-a`. La reprise utilise la commande `resume`. Pour suspendre le pilote, arrêter son traitement de notifications et retirer `MBC_SITES_ENABLED` du backend de test avant son redémarrage. Le build mobile historique reste utilisable avec son serveur habituel. Conserver le schéma et le journal pour examiner les opérations en cours. Aucune suppression de table n’est nécessaire pour cette suspension.

### Réservations en visite

Les applications lisent la capacité `bookings` dans `/multisite/me`. Dans **Services de la base → Infrastructures**, choisir un lieu réservable, puis un créneau. Les horaires sont ceux de la base. Le serveur revérifie les ouvertures, fermetures, chevauchements, délais et quota au moment de la demande. Les réservations terminées libèrent leur place, indépendamment du nettoyage périodique. L’agent retrouve le statut et le motif d’un refus dans **Mes réservations**, même en visite. Le responsable traite la demande dans **Demandes → Réservations de lieux**.

### Une publication à partir d’un mail

Le workflow `n8n/publications-pilote.json` relaie une proposition éditoriale. Utiliser une source dédiée, provisionnée avec la commande `publication-source` et les mêmes arguments que `source`. Dans le Worker, après vérification de l’expéditeur, signer le titre et le texte destinés à la publication avec `signPublicationReceipt` et transmettre `sender`, `messageId`, `title`, `body` et `receipt` au webhook authentifié. Le secret de dépôt identifie la base. Configurer les deux credentials Header Auth et l’URL du backend de recette dans l’export avant activation. Un rejeu renvoie le même brouillon.

Dans **Publications**, un éditeur corrige le texte, sélectionne l’accueil et/ou la date de l’agenda, puis soumet la version à un autre valideur. Une notification exige de cocher explicitement la diffusion aux agents affectés. Un événement seul apparaît dans l’agenda de sa base. Le rejet du mail, la préparation et la réception ne déclenchent aucun envoi.

### Reprise du catalogue historique sur copie

Sur une restauration datant de la période où une seule base utilisait le backend, renseigner `MBC_STAGING_COPY_DATABASE_URL` avec la connexion de cette copie. Lancer `node multisite/import-catalog.cjs preview <code-base> <date-de-copie-UTC>`. Les totaux couvrent les huit collections racines. Les demandes héritent de la base de leur lieu ou de leur matériel. Chaque document déjà rattaché, en cours de rattachement ou modifié après la date indiquée reste en dehors du lot. Les menus disposent de leur propre import.

Après vérification des totaux, `node multisite/import-catalog.cjs apply <code-base> <date-de-copie-UTC> <empreinte>` rattache le lot dans une transaction et consigne le résultat. Une nouvelle prévisualisation doit donner zéro pour les documents repris. Conserver la sauvegarde source pour répéter la recette de migration.

L’adaptateur `cloudflare/forward-publication.mjs` se branche après l’authentification de l’expéditeur dans le Worker. Il sélectionne la route par couple adresse destinataire et expéditeur authentifié. Chaque route fournit `recipient`, `sender`, `site`, `webhook` et un `headerSecret` dédié. Configurer le Header Auth entrant de n8n avec le nom `Authorization` et la valeur `Bearer <headerSecret>`. L’adaptateur exige l’identifiant du brouillon en réponse. Une adresse sans route rend la main au traitement existant.

### Assistant de rédaction et boucle de validation dans n8n

Le workflow `n8n/assistant-pilote.json` porte la boucle de validation humaine.

1. Le portail, ou le mail par le flux courriel, appelle le webhook `mbc-assistant` du workflow.
2. Gemini rédige une proposition.
3. n8n la dépose sur `POST /multisite/assist/proposals` avec `$execution.resumeUrl`, puis attend dans le nœud Wait, jusqu’à 14 jours.
4. Dans le portail ou l’éditeur visuel, la personne choisit Valider, Réorienter (avec une consigne) ou Abandonner. Le serveur appelle alors le lien de reprise :
   - Réorienter ramène le workflow sur Gemini avec la consigne et la proposition précédente ;
   - Valider publie côté serveur : un menu est publié tout de suite, un flash info passe à la relecture d’une deuxième personne ; n8n est prévenu et se termine.
5. Rien n’est publié sans décision humaine.

**Variables du serveur :**
- `MBC_SITES_ASSIST_URL` : URL HTTPS du webhook `mbc-assistant`. L’origine sert aussi de seule origine admise pour les liens de reprise.
- `MBC_SITES_ASSIST_SECRET` : 32 caractères au moins. Le serveur l’envoie à n8n, au webhook comme aux liens de reprise.
- `MBC_SITES_ASSIST_CALLBACK_SECRET` : 32 caractères au moins. n8n l’envoie au serveur pour déposer ses propositions.

**Dans n8n :**
- deux credentials Header Auth `Authorization: Bearer <MBC_SITES_ASSIST_SECRET>`, l’un sur le webhook, l’autre sur le nœud Wait ;
- un credential Header Auth `Authorization: Bearer <MBC_SITES_ASSIST_CALLBACK_SECRET>` sur « Déposer la proposition » ;
- le credential Gemini de test ;
- l’URL du serveur de recette dans « Déposer la proposition ».

Pour qu’un menu reçu par courriel passe par la même boucle, le flux courriel envoie au webhook `{origin: "mail", site, sender, source, kind: "menu", text, file}` au lieu de déposer directement le brouillon.

### Éditeur visuel (comparaison A/B)

`cms-src/` contient l’éditeur visuel (React, Tailwind, Motion), compilé dans `web/cms/` avec `npm run build`, et servi sous `/multisite/cms/`. L’interface classique reste sous `/multisite/`. Les deux utilisent les mêmes routes et les mêmes règles. L’éditeur montre le téléphone tel que l’app l’affiche, à partir de `GET /sites/:site/board`.
