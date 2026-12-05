---
name: proconnect
description: Intégrer ou diagnostiquer ProConnect pour un fournisseur de service ou d’identité à partir de la documentation officielle française. Utiliser pour OIDC, MFA, claims, Internet/RIE, clients de recette et production, habilitations et parcours de connexion.
---

# ProConnect

Identifier d’abord le rôle de l’application (service consommateur ou fournisseur d’identité), le réseau du composant concerné (Internet ou RIE) et l’environnement (intégration ou production). Ces trois réponses déterminent le bon contrat technique. Une adresse professionnelle en intranet ne suffit pas à situer le serveur du service sur le RIE.

## Choisir la référence

- **Brancher un service, un portail ou une app mobile**. Suivre le [parcours de connexion](references/integration.md#connecter-un-service), puis ouvrir la fiche officielle de l’étape concernée. Pour une panne, partir de la requête qui échoue et du code remonté.
- **Exiger la MFA, rapprocher des comptes ou accorder des droits de gestion**. Suivre les [règles de décision](references/integration.md#identité-mfa-et-droits). Distinguer les garanties de ProConnect des règles d’autorisation propres à l’application.
- **Brancher un annuaire ou un fournisseur d’identité**. Suivre le [parcours FI](references/integration.md#fournir-des-identités), puis la fiche du logiciel et le scénario officiel de recette.
- **Traiter tout autre sujet du portail**, y compris certification dirigeant, protection des données, boutons, SSO, introspection ou migration AgentConnect. Le [catalogue](references/catalogue.md) contient une entrée par page, avec sa décision d’usage et son lien officiel.

Pour conseiller ou modifier une intégration, citer la page officielle précise. Relire la version publiée pour les domaines, les IP, les formulaires, la disponibilité MFA d’un FI, le calendrier et les fonctionnalités expérimentales. Vérifier les métadonnées Discovery du bon environnement pour un paramètre négocié. Si la documentation ne promet pas une capacité, le dire et distinguer ce qu’une recette démontre. Une simulation locale valide le code du service ; seuls des essais d’intégration établissent le comportement de la fédération avec le FI choisi.

## Actualiser la couverture

La référence est le [code de l’Espace Partenaires](https://github.com/proconnect-gouv/proconnect-espace-partenaires/tree/main/src/pages/docs). Le dépôt historique proconnect-documentation est archivé. Le catalogue recense les pages sous /docs, y compris les MDX et les configurations de FI imbriquées. Les RFC, formulaires, tableaux opérationnels et manuels d’éditeurs liés par ces pages restent consultables chez leurs éditeurs.

Depuis le dossier du skill, exécuter `python3 scripts/couverture.py /chemin/vers/proconnect-espace-partenaires` sur une copie à jour du dépôt officiel. Le script compare le contenu de chaque page à l’empreinte du catalogue. Examiner les pages nouvelles, modifiées ou disparues, réviser leur synthèse et les règles qui en dépendent avant d’actualiser les empreintes. L’option `--lire /docs/fournisseur-service/double_authentification` affiche le texte source intégral de cette page depuis la copie locale.
